"""Fresh synthetic review packets; no user database, lifespan or mail calls."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from uuid import NAMESPACE_URL, uuid5

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

import backend.access as access
import backend.db.annotation_packet as packet
from backend.db.annotation_review import baseline
from backend.db.knowledge import current_corpus, document_id, seed_knowledge
from backend.db.models import AnnotationHead, AnnotationRevision, KnowledgeOccurrence, ReadingDocument
from backend.db.session import Base, get_db
from backend.main import app


def ident(name):
    return str(uuid5(NAMESPACE_URL, 'synthetic-packet:' + name))


def seed(db):
    context = {"paragraphs": ["从𠀀师从。", "学习。"], "source_url": "https://example.org/seed",
               "text_version": "合成v1", "author": "合成作者", "era": "合成时代",
               "extent": "EXCERPT", "work_note": "合成节选"}
    corpus = {"合成材料": context, "未入库": {**context, "text_version": "missing"}}
    docid = document_id("合成材料", context)
    doc = ReadingDocument(id=docid, source="合成材料", context=context, corpus_hash=docid)
    db.add(doc)
    oldcontext = {**context, "text_version": "old"}
    oldid = document_id("合成材料", oldcontext)
    db.add(ReadingDocument(id=oldid, source="合成材料", context=oldcontext, corpus_hash=oldid))
    db.flush()
    rows = {}
    for name, p, start, end, kind, document in [
        ('seed', 0, 0, 1, 'ANNOTATION', docid), ('head', 0, 1, 2, 'ANNOTATION', docid),
        ('stable', 1, 0, 2, 'ANNOTATION', docid), ('position', 0, 2, 3, 'POSITION', docid),
        ('old', 0, 0, 1, 'ANNOTATION', oldid),
    ]:
        row = KnowledgeOccurrence(id=ident(name), document_id=document, occurrence_key=name, kind=kind,
            paragraph_index=p, start=start, end=end, surface=context['paragraphs'][p][start:end],
            sentence=context['paragraphs'][p], sense_key=None if name == 'seed' else name,
            meaning='原始义', part_of_speech='动词', variability='CONTEXTUAL', reasoning='原始推断', status='APPROVED')
        rows[name] = row
        db.add(row)
    db.flush()
    payload = {**baseline(rows['head'], doc), 'version': 2, 'status': 'APPROVED', 'meaning': '修订𠀀义',
               'citation': '\t\u3000\xa0', 'source_url': '', 'reviewer': '不返回的署名', 'reviewed_at': '不返回的时间'}
    db.add(AnnotationHead(annotation_id=rows['head'].id, version=2, payload=payload))
    db.add(AnnotationRevision(annotation_id=rows['seed'].id, version=9, action='REVIEW',
        actor='历史署名', note='不返回历史', payload={**payload, 'citation': '不能回填历史'}))
    db.commit()
    return SimpleNamespace(corpus=corpus, document=docid, rows=rows, context=context)


@pytest.fixture
def fixture(monkeypatch):
    engine = create_engine('sqlite:///:memory:', connect_args={'check_same_thread': False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    db = Session(engine)
    f = seed(db)
    f.db, f.engine = db, engine
    monkeypatch.setattr(packet, 'current_corpus', lambda: f.corpus)
    yield f
    db.close()
    engine.dispose()


def read(f):
    return packet.annotation_packet(f.db, f.document)


def failure(code, status, action):
    with pytest.raises(HTTPException) as raised:
        action()
    assert raised.value.status_code == status
    assert raised.value.detail == {'code': 'ANNOTATION_PACKET_' + code}


def test_exact_projection_effective_head_unicode_and_canonical_digest(fixture):
    value = read(fixture)
    assert set(value) == {'version', 'document', 'summary', 'items', 'snapshot_sha256'}
    assert value['version'] == 'annotation-review-packet-v1'
    assert value['document'] == {'id': fixture.document, 'source': '合成材料', **fixture.context}
    assert [item['id'] for item in value['items']] == [fixture.rows[name].id for name in ('seed', 'head', 'stable')]
    assert all(set(item) == set(packet._ITEM_FIELDS) for item in value['items'])
    assert value['items'][0]['status'] == 'DRAFT' and value['items'][0]['version'] == 0
    assert value['items'][0]['sense_key'] == '' and value['items'][0]['citation'] == ''
    assert value['items'][1]['meaning'] == '修订𠀀义' and value['items'][1]['token'] == '𠀀'
    assert value['items'][1]['source_url'] == ''  # Never fallback to original URL.
    assert value['summary'] == {'annotations': 3, 'draft': 2, 'approved': 1,
                               'missing_citation': 3, 'missing_source_url': 1, 'missing_either': 3}
    core = {key: val for key, val in value.items() if key != 'snapshot_sha256'}
    expected = json.dumps(core, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()
    assert value['snapshot_sha256'] == hashlib.sha256(expected).hexdigest()
    assert read(fixture) == value
    text = json.dumps(value, ensure_ascii=False)
    assert '不返回' not in text and '历史署名' not in text and 'reviewer' not in text


def test_one_read_statement_no_flush_commit_or_learning_write(fixture):
    f = fixture
    pending = ReadingDocument(id=ident('pending'), source='unsaved', context={}, corpus_hash='pending')
    f.db.add(pending)
    statements = []
    event.listen(f.engine, 'before_cursor_execute', lambda conn, cursor, statement, *args: statements.append(statement))
    for name in ('flush', 'commit'):
        setattr(f.db, name, lambda: pytest.fail('read attempted write'))
    value = read(f)
    assert len(statements) == 1 and statements[0].lstrip().startswith('WITH')
    assert value['summary']['annotations'] == 3 and pending in f.db.new


@pytest.mark.parametrize('value', ['', 'not-a-uuid', None, 1, True, 'f' * 37])
def test_invalid_ids(fixture, value):
    failure('INVALID_REQUEST', 422, lambda: packet.annotation_packet(fixture.db, value))


def test_missing_historical_and_outside_current_documents_fail_closed(fixture):
    f = fixture
    for docid in (ident('missing'), f.rows['old'].document_id, document_id('未入库', f.corpus['未入库'])):
        failure('UNAVAILABLE', 404, lambda: packet.annotation_packet(f.db, docid))


def test_empty_current_document_is_valid_and_current_empty_corpus_is_not(fixture):
    f = fixture
    for row in list(f.db.scalars(select(AnnotationHead))):
        f.db.delete(row)
    for row in list(f.db.scalars(select(KnowledgeOccurrence))):
        f.db.delete(row)
    f.db.commit()
    value = read(f)
    assert value['items'] == [] and all(count == 0 for count in value['summary'].values())
    f.corpus.clear()
    failure('UNAVAILABLE', 404, lambda: read(f))


@pytest.mark.parametrize('value', [None, '', '\u3000\t\xa0', '\u2002\u2029'])
def test_blank_head_fields_and_null_are_not_refilled(fixture, value):
    f = fixture
    head = f.db.get(AnnotationHead, f.rows['head'].id)
    head.payload = {**head.payload, 'citation': value, 'source_url': value}
    f.db.commit()
    item = read(f)['items'][1]
    assert item['citation'] == (value or '') and item['source_url'] == (value or '')
    assert read(f)['summary']['missing_source_url'] == 1


@pytest.mark.parametrize('field,value', [('version', 1), ('version', True), ('version', 2 ** 53),
    ('status', 'UNKNOWN'), ('status', []), ('variability', 'UNKNOWN'), ('variability', {}), ('meaning', None), ('meaning', 'x' * 2001),
    ('citation', []), ('source_url', 123), ('reasoning', 'x' * 4001)])
def test_corrupt_head_payload_fails_instead_of_inventing_fields(fixture, field, value):
    f = fixture
    head = f.db.get(AnnotationHead, f.rows['head'].id)
    head.payload = {**head.payload, field: value}
    f.db.commit()
    failure('INVALID_DATA', 503, lambda: read(f))


@pytest.mark.parametrize('field,value', [('paragraph_index', 2), ('start', -1), ('end', 100),
    ('surface', 'wrong'), ('sentence', 'x' * 20001), ('sense_key', 'x' * 161)])
def test_corrupt_position_and_seed_fields(fixture, field, value):
    setattr(fixture.rows['seed'], field, value)
    fixture.db.commit()
    failure('INVALID_DATA', 503, lambda: read(fixture))


@pytest.mark.parametrize('value', ['', '\u3000\t\xa0'])
@pytest.mark.parametrize('field', ['source', 'token', 'sentence', 'meaning', 'part_of_speech', 'reasoning'])
def test_required_text_rejects_python_strip_blank(fixture, field, value):
    f = fixture
    if field == 'source':
        f.db.get(ReadingDocument, f.document).source = value
    elif field in {'token', 'sentence'}:
        setattr(f.rows['seed'], 'surface' if field == 'token' else field, value)
    else:
        head = f.db.get(AnnotationHead, f.rows['head'].id)
        head.payload = {**head.payload, field: value}
    f.db.commit()
    failure('INVALID_DATA', 503, lambda: read(f))


def test_full_packet_bytes_and_item_limits_reject_without_truncation(fixture, monkeypatch):
    original = read(fixture)
    monkeypatch.setattr(packet, 'MAX_BYTES', len(packet.canonical_bytes(original)) - 1)
    failure('TOO_LARGE', 413, lambda: read(fixture))
    monkeypatch.setattr(packet, 'MAX_BYTES', 8 * 1024 * 1024)
    monkeypatch.setattr(packet, 'MAX_ITEMS', 2)
    failure('TOO_LARGE', 413, lambda: read(fixture))


def test_sql_raw_json_budget_rejects_before_decoding(fixture, monkeypatch):
    monkeypatch.setattr(packet, 'MAX_RAW_JSON', 1)
    monkeypatch.setattr(packet, '_decode', lambda *args: pytest.fail('oversized JSON decoded'))
    failure('TOO_LARGE', 413, lambda: read(fixture))


@pytest.mark.parametrize('field,value', [('extent', []), ('author', 'x' * 201),
    ('text_version', 'x' * 201), ('work_note', 'x' * 4001), ('paragraphs', [None]),
    ('paragraphs', ['x'] * 501)])
def test_invalid_document_metadata_fails_closed(fixture, field, value):
    doc = fixture.db.get(ReadingDocument, fixture.document)
    doc.context = {**doc.context, field: value}
    fixture.db.commit()
    failure('INVALID_DATA', 503, lambda: read(fixture))


def test_actual_eight_mebibyte_limit_is_not_a_truncated_success(fixture):
    doc = fixture.db.get(ReadingDocument, fixture.document)
    doc.context = {**doc.context, 'paragraphs': fixture.context['paragraphs'] + ['x' * 20000] * 430}
    fixture.db.commit()
    failure('TOO_LARGE', 413, lambda: read(fixture))


def test_actual_two_thousand_item_limit_is_not_a_truncated_success(fixture):
    for index in range(2001):
        fixture.db.add(KnowledgeOccurrence(id=ident('limit' + str(index)), document_id=fixture.document,
            occurrence_key='limit' + str(index), kind='ANNOTATION', paragraph_index=0, start=0, end=1,
            surface='从', sentence='从𠀀师从。', sense_key='limit' + str(index), meaning='合成义',
            part_of_speech='动词', variability='STABLE', reasoning='合成说明', status='DRAFT'))
    fixture.db.commit()
    failure('TOO_LARGE', 413, lambda: read(fixture))


def test_status_changed_to_draft_is_current_and_digest_ignores_review_identity(fixture):
    f = fixture
    before = read(f)
    head = f.db.get(AnnotationHead, f.rows['head'].id)
    head.payload = {**head.payload, 'reviewer': '另一个署名', 'reviewed_at': '另一个时间', 'unused': '不导出'}
    f.db.commit()
    assert read(f) == before
    head.version = 3
    head.payload = {**head.payload, 'version': 3, 'status': 'DRAFT', 'meaning': '撤销后修改'}
    f.db.commit()
    after = read(f)
    assert after['summary']['approved'] == 0 and after['summary']['draft'] == 3
    assert after['snapshot_sha256'] != before['snapshot_sha256']


def test_tied_location_stable_id_order_and_disjoint_null_sources(fixture):
    f = fixture
    for name in ('z-tie', 'a-tie'):
        f.db.add(KnowledgeOccurrence(id=ident(name), document_id=f.document, occurrence_key=name,
            kind='ANNOTATION', paragraph_index=0, start=0, end=1, surface='从', sentence='从𠀀师从。',
            sense_key=name, meaning='合成义', part_of_speech='动词', variability='STABLE', reasoning='合成说明', status='DRAFT'))
    doc = f.db.get(ReadingDocument, f.document)
    doc.context = {**doc.context, 'source_url': None}
    f.db.commit()
    value = read(f)
    tied = [item['id'] for item in value['items'] if item['paragraph_index'] == 0 and item['start'] == 0]
    assert tied == sorted(tied) and value['document']['source_url'] == ''
    assert all(item['source_url'] == '' for item in value['items'])


@pytest.fixture
def client(fixture, monkeypatch):
    settings = SimpleNamespace(mode='local', admin_enabled=True, allowed_origins=('http://testserver',), production=False)
    identity = SimpleNamespace(id='synthetic', role='admin')
    monkeypatch.setattr(access, 'load_access_settings', lambda: settings)
    monkeypatch.setattr(access, 'current_session', lambda *args: None if identity.id is None else (identity, SimpleNamespace()))
    previous = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = lambda: fixture.db
    value = TestClient(app, headers={"X-Wenyan-Training-Contract": "guided-v1"})
    yield value, settings, identity
    value.close()
    if previous is None:
        app.dependency_overrides.pop(get_db, None)
    else:
        app.dependency_overrides[get_db] = previous


@pytest.mark.parametrize('mode,enabled,role,user,status', [('local', False, 'admin', 'synthetic', 404),
    ('invite', False, 'admin', None, 401), ('invite', False, 'admin', 'synthetic', 404),
    ('invite', True, 'learner', 'synthetic', 403), ('invite', True, 'admin', 'synthetic', 200)])
def test_inherited_auth_admin_and_no_store(fixture, client, mode, enabled, role, user, status):
    value, settings, identity = client
    settings.mode, settings.admin_enabled = mode, enabled
    identity.role, identity.id = role, user
    response = value.get('/api/v1/admin/knowledge/documents/' + fixture.document + '/review-packet')
    assert response.status_code == status and response.headers['Cache-Control'] == 'no-store'


def test_concurrent_update_snapshot_cannot_mix_rows_and_digest(monkeypatch):
    output = Path(__file__).resolve().parents[2] / 'output/test-runs'
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='annotation-packet-', dir=output) as temp:
        engine = create_engine('sqlite:///' + (Path(temp) / 'fresh.db').as_posix())
        with engine.begin() as conn:
            conn.exec_driver_sql('PRAGMA journal_mode=WAL')
        Base.metadata.create_all(engine)
        with Session(engine) as writer:
            f = seed(writer)
            head_id = f.rows['head'].id
        monkeypatch.setattr(packet, 'current_corpus', lambda: f.corpus)
        changed = False
        def change_after_execute(conn, cursor, statement, *args):
            nonlocal changed
            if changed or not statement.lstrip().startswith('WITH'):
                return
            changed = True
            with Session(engine) as writer:
                head = writer.get(AnnotationHead, head_id)
                head.version = 3
                head.payload = {**head.payload, 'version': 3, 'status': 'DRAFT', 'meaning': '并发修订'}
                writer.commit()
        event.listen(engine, 'after_cursor_execute', change_after_execute)
        with Session(engine) as reader:
            before = packet.annotation_packet(reader, f.document)
        with Session(engine) as reader:
            after = packet.annotation_packet(reader, f.document)
        assert before['items'][1]['version'] == 2 and before['summary']['approved'] == 1
        assert after['items'][1]['version'] == 3 and after['summary']['approved'] == 0
        assert before['snapshot_sha256'] != after['snapshot_sha256'] and changed
        engine.dispose()


def test_all_public_seed_documents_are_exportable(monkeypatch):
    engine = create_engine('sqlite:///:memory:')
    Base.metadata.create_all(engine)
    corpus = current_corpus()
    monkeypatch.setattr(packet, 'current_corpus', lambda: corpus)
    reports = []
    with Session(engine) as db:
        seed_knowledge(db, corpus=corpus)
        db.commit()
        for source, context in sorted(corpus.items()):
            value = packet.annotation_packet(db, document_id(source, context))
            reports.append((source, len(value['items']), len(packet.canonical_bytes(value))))
    expected = {
        "《宋史·范仲淹传》", "《论语·述而》", "《论语·颜渊》", "《岳阳楼记》", "《桃花源记》",
        "《山行》", "《晏子春秋·内篇杂下》", "《滕王阁序》", "《孟子·尽心上》", "《劝学》",
        "《送东阳马生序》", "《师说》", "《核舟记》", "《陋室铭》", "《爱莲说》", "《诫子书》",
        "《卖油翁》", "《答谢中书书》", "《与朱元思书》",
    }
    assert {source for source, _, _ in reports} == expected
    assert all(count > 0 and size <= packet.MAX_BYTES for _, count, size in reports)
    print('PUBLIC_SEED_PACKET_COUNTS_BYTES', json.dumps(reports, ensure_ascii=False))
    engine.dispose()
