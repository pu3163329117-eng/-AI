"""Only fresh synthetic SQLite and public corpus; no real accounts or calls."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from urllib.parse import urlsplit
from uuid import UUID, NAMESPACE_URL, uuid5
import json
import subprocess
import sys

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, func, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

import backend.access as access
import backend.db.knowledge_evidence as evidence
from backend.db.knowledge import current_corpus, seed_knowledge
from backend.db.models import AnnotationHead, AnnotationRevision, KnowledgeOccurrence, ReadingDocument
from backend.db.session import Base, get_db
from backend.domain.knowledge import corpus_hash, locate_annotation, sentence_for
from backend.domain.knowledge_annotations import ANNOTATIONS
from backend.domain.knowledge_evidence import evidence_catalog, TOKENS
from backend.main import app


FIELDS = {'id', 'token', 'document_id', 'source', 'corpus_hash', 'text_version', 'extent', 'paragraph_index',
          'start', 'end', 'sentence', 'annotation_id', 'sense_key', 'availability', 'annotation_version',
          'annotation_status', 'evidence_kind', 'catalog_status', 'source_title', 'source_url', 'source_locator',
          'source_quote', 'source_checked_on', 'version_note', 'interpretation_source_status', 'related_ids'}


def seed_candidates(db):
    corpus, entries = current_corpus(), evidence_catalog()
    documents = {item['document_id']: item for item in entries}
    for docid, item in documents.items():
        db.add(ReadingDocument(id=docid, source=item['source'], context=corpus[item['source']], corpus_hash=item['corpus_hash']))
    db.flush()
    for item in entries:
        p, start, end, sense = (item[key] for key in ('paragraph_index', 'start', 'end', 'sense_key'))
        db.add(KnowledgeOccurrence(id=item['annotation_id'], document_id=item['document_id'],
            occurrence_key=f'annotation:{p}:{start}:{end}:{sense}', kind='ANNOTATION', paragraph_index=p,
            start=start, end=end, surface=item['token'], sentence=item['sentence'], sense_key=sense,
            meaning='合成测试义，不作为公开知识', part_of_speech='测试词类', variability='CONTEXTUAL',
            reasoning='合成理由', status='APPROVED'))
    db.commit()
    return corpus, entries


@pytest.fixture
def fixture():
    engine = create_engine('sqlite:///:memory:', connect_args={'check_same_thread': False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        corpus, entries = seed_candidates(db)
        yield SimpleNamespace(engine=engine, db=db, corpus=corpus, entries=entries)
    engine.dispose()


def read(f, **filters):
    return evidence.evidence_candidates(f.db, **filters)


def add_head(f, entry=0, version=2, status='APPROVED', **extra):
    head = AnnotationHead(annotation_id=f.entries[entry]['annotation_id'], version=version,
        payload={'version': version, 'status': status, 'meaning': '人工头记录不得覆盖', 'citation': '',
                 'source_url': '', 'reviewer': '不外发的署名', 'reviewed_at': '不外发的时间', **extra})
    f.db.add(head)
    f.db.commit()
    return head


def test_exact_contract_sixteen_real_positions_and_careful_claims(fixture):
    value = read(fixture)
    assert set(value) == {'version', 'batch_id', 'summary', 'items'}
    assert value['version'] == 'knowledge-evidence-v1' and value['batch_id'] == 'core-eight-20261025'
    assert value['summary'] == {'targets': 8, 'candidates': 16, 'available': 16, 'unavailable': 0,
                                'original_context': 16, 'interpretation_sources': 0, 'applied': 0}
    assert len({item['id'] for item in value['items']}) == 16
    assert {item['token'] for item in value['items']} == set(TOKENS)
    for item in value['items']:
        assert set(item) == FIELDS
        assert item['evidence_kind'] == 'ORIGINAL_CONTEXT' and item['catalog_status'] == 'CANDIDATE'
        assert item['interpretation_source_status'] == 'NOT_PROVIDED'
        assert item['annotation_version'] == 0 and item['annotation_status'] == 'DRAFT'
        assert UUID(item['annotation_id']) and UUID(item['document_id'])
        context = fixture.corpus[item['source']]
        assert corpus_hash(item['source'], context) == item['corpus_hash']
        assert context['text_version'] == item['text_version'] and context['extent'] == item['extent']
        assert context['paragraphs'][item['paragraph_index']][item['start']:item['end']] == item['token']
        assert sentence_for(context['paragraphs'][item['paragraph_index']], item['start'], item['end']) == item['sentence']
        matches = [locate_annotation(context, a) for a in ANNOTATIONS
                   if a['source'] == item['source'] and a['sense_key'] == item['sense_key']]
        assert any((a['paragraph_index'], a['start'], a['end']) ==
                   (item['paragraph_index'], item['start'], item['end']) for a in matches)
        assert urlsplit(item['source_url']).scheme == 'https'
        assert urlsplit(item['source_url']).hostname in {'zh.wikisource.org', 'en.wikisource.org'}
        assert item['source_quote'] and item['source_locator'] and item['version_note']
        assert item['source_checked_on'] == '2026-10-25'
        related = [other for other in value['items'] if other['id'] in item['related_ids']]
        assert len(related) == 1 and related[0]['token'] == item['token'] and related[0]['document_id'] != item['document_id']
    assert read(fixture) == value
    assert len(json.dumps(value, ensure_ascii=False).encode('utf-8')) < 100000


def test_public_catalog_returns_fresh_metadata():
    first, second = evidence_catalog(), evidence_catalog()
    first[0]['related_ids'].clear()
    first[0]['source_url'] = 'modified'
    assert second == evidence_catalog()


def test_shanxing_source_quote_preserves_unpunctuated_web_lines_not_teaching_sentence():
    item = next(item for item in evidence_catalog() if item['id'].endswith(':zuo-shanxing'))
    assert item['source_quote'] == '停车坐爱枫林晚\n霜叶红于二月花'
    assert item['sentence'] == '停车坐爱枫林晚，霜叶红于二月花。'
    assert '网页两行、无标点' in item['version_note'] and '逗号、句号教学标点' in item['version_note']
    assert (item['paragraph_index'], item['start'], item['end']) == (0, 18, 19)
    assert item['corpus_hash'] == '810e7969b4c981dcdff4a57fff01de8cfd5a62d133f20fc3899c7cc64090a3d7'


def test_catalog_is_stdlib_only_and_does_not_import_database_or_settings():
    code = """import sys
from pathlib import Path
sys.path.insert(0, str(Path.cwd()))
from backend.domain.knowledge_evidence import evidence_catalog
assert len(evidence_catalog()) == 16
assert not any(name.startswith(('backend.db', 'sqlalchemy', 'dotenv', 'backend.main')) for name in sys.modules)
print('STDLIB_CATALOG_ONLY')
"""
    result = subprocess.run([sys.executable, '-B', '-I', '-S', '-c', code],
        cwd=Path(__file__).resolve().parents[2], capture_output=True, text=True, check=False)
    assert result.returncode == 0 and result.stdout.strip() == 'STDLIB_CATALOG_ONLY', result.stderr


def test_head_version_status_preserved_no_citation_or_url_fallback(fixture):
    f = fixture
    head = add_head(f)
    before = deepcopy(head.payload)
    f.db.add(AnnotationRevision(annotation_id=f.entries[1]['annotation_id'], version=99, action='REVIEW',
        actor='历史署名', note='不得返回', payload={'version': 99, 'status': 'APPROVED'}))
    f.db.commit()
    value = read(f)
    assert (value['items'][0]['annotation_version'], value['items'][0]['annotation_status']) == (2, 'APPROVED')
    assert (value['items'][1]['annotation_version'], value['items'][1]['annotation_status']) == (0, 'DRAFT')
    assert head.payload == before and head.payload['source_url'] == '' and head.payload['citation'] == ''
    text = json.dumps(value, ensure_ascii=False)
    assert '历史署名' not in text and '不外发' not in text and '人工头记录' not in text and 'reviewer' not in text
    head.version = 3
    head.payload = {**head.payload, 'version': 3, 'status': 'DRAFT'}
    f.db.commit()
    assert read(f)['items'][0]['annotation_status'] == 'DRAFT'


@pytest.mark.parametrize('head_version,payload_version,status', [(2, 1, 'APPROVED'), (2, True, 'APPROVED'),
    (2, None, 'DRAFT'), (-1, -1, 'DRAFT'), (2 ** 53, 2 ** 53, 'DRAFT'), (2, 2, 'PUBLISHED')])
def test_corrupt_or_inconsistent_head_is_unavailable_not_approved(fixture, head_version, payload_version, status):
    f = fixture
    add_head(f, version=head_version, status=status)
    head = f.db.get(AnnotationHead, f.entries[0]['annotation_id'])
    head.version = head_version
    head.payload = {**head.payload, 'version': payload_version}
    f.db.commit()
    item = read(f)['items'][0]
    assert item['availability'] == 'UNAVAILABLE' and item['annotation_version'] is None and item['annotation_status'] is None


@pytest.mark.parametrize('field,value', [('kind', 'POSITION'), ('surface', '别'), ('start', 106),
    ('end', 109), ('paragraph_index', 0), ('sense_key', 'other'), ('sentence', '历史句'), ('occurrence_key', 'other')])
def test_occurrence_drift_cannot_attach_evidence_to_wrong_word(fixture, field, value):
    f = fixture
    setattr(f.db.get(KnowledgeOccurrence, f.entries[0]['annotation_id']), field, value)
    f.db.commit()
    response = read(f)
    assert response['items'][0]['availability'] == 'UNAVAILABLE'
    assert response['summary']['available'] == 15 and response['summary']['unavailable'] == 1


@pytest.mark.parametrize('payload', [None, [], 'bad', {}, {'status': 'APPROVED', 'version': '2'}])
def test_nonobject_or_missing_head_fields_fail_closed(fixture, payload):
    f = fixture
    head = add_head(f)
    head.payload = payload
    f.db.commit()
    item = read(f)['items'][0]
    assert item['availability'] == 'UNAVAILABLE' and item['annotation_version'] is None and item['annotation_status'] is None


@pytest.mark.parametrize('kind', ['hash', 'saved_context', 'source', 'current_context', 'missing_current'])
def test_document_version_and_saved_context_must_match_current_pin(fixture, monkeypatch, kind):
    f = fixture
    doc = f.db.get(ReadingDocument, f.entries[0]['document_id'])
    if kind == 'hash':
        doc.corpus_hash = '0' * 64
    elif kind == 'saved_context':
        doc.context = {**doc.context, 'text_version': 'new teaching edition'}
    elif kind == 'source':
        doc.source = 'different source'
    else:
        corpus = deepcopy(f.corpus)
        if kind == 'missing_current':
            corpus.pop(f.entries[0]['source'])
        else:
            corpus[f.entries[0]['source']]['paragraphs'][0] += '变化'
        monkeypatch.setattr(evidence, 'current_corpus', lambda: corpus)
    f.db.commit()
    assert read(f)['items'][0]['availability'] == 'UNAVAILABLE'


def test_missing_rows_not_seeded_and_historical_same_text_not_borrowed(fixture):
    f = fixture
    entry = f.entries[0]
    f.db.delete(f.db.get(KnowledgeOccurrence, entry['annotation_id']))
    f.db.commit()
    oldid = str(uuid5(NAMESPACE_URL, 'old-' + entry['document_id']))
    f.db.add(ReadingDocument(id=oldid, source=entry['source'], context=f.corpus[entry['source']], corpus_hash='old'))
    f.db.flush()
    f.db.add(KnowledgeOccurrence(id=str(uuid5(NAMESPACE_URL, 'old-row')), document_id=oldid, kind='ANNOTATION',
        occurrence_key='old', surface=entry['token'], paragraph_index=entry['paragraph_index'],
        start=entry['start'], end=entry['end'], sentence=entry['sentence'], sense_key=entry['sense_key'], status='DRAFT'))
    f.db.commit()
    before = f.db.scalar(select(func.count()).select_from(KnowledgeOccurrence))
    assert read(f)['items'][0]['availability'] == 'UNAVAILABLE'
    assert f.db.scalar(select(func.count()).select_from(KnowledgeOccurrence)) == before


def test_filters_intersect_stably_and_zero_results_are_honest(fixture):
    f = fixture
    first = f.entries[0]
    for token in TOKENS:
        result = read(f, token=token)
        assert result['summary']['candidates'] == 2 and result['summary']['targets'] == 1
    result = read(f, document=first['document_id'], token=first['token'])
    assert len(result['items']) == 1 and result['items'][0]['id'] == first['id']
    for args in ({'document': first['document_id'], 'token': '假'}, {'document': '00000000-0000-0000-0000-000000000000'}):
        response = read(f, **args)
        assert response['items'] == [] and all(value == 0 for value in response['summary'].values())
    assert read(f) == read(f)


@pytest.mark.parametrize('args', [{'document': ''}, {'document': 'not-uuid'}, {'document': 1}, {'document': True},
    {'document': '00000000000000000000000000000000'}, {'token': ''}, {'token': '𠀀'}, {'token': '从假'}, {'token': 1}])
def test_invalid_filter_direct_call_rejected(fixture, args):
    with pytest.raises(HTTPException) as error:
        read(fixture, **args)
    assert error.value.status_code == 422 and error.value.detail == {'code': 'EVIDENCE_CANDIDATES_INVALID_REQUEST'}


def test_one_statement_no_autoflush_flush_commit_or_learning_write(fixture):
    f = fixture
    pending = ReadingDocument(id='pending', source='unsaved', context={}, corpus_hash='pending')
    f.db.add(pending)
    statements = []
    event.listen(f.engine, 'before_cursor_execute', lambda conn, cursor, statement, *args: statements.append(statement))
    for name in ('flush', 'commit'):
        setattr(f.db, name, lambda: pytest.fail('read attempted a write'))
    response = read(f)
    assert response['summary']['candidates'] == 16 and pending in f.db.new
    assert len(statements) == 1 and statements[0].lstrip().startswith('SELECT')
    assert 'LIMIT' in statements[0] and not any('training_' in text or 'auth_' in text for text in statements)


@pytest.fixture
def client(fixture, monkeypatch):
    settings = SimpleNamespace(mode='local', admin_enabled=True, allowed_origins=('http://testserver',), production=False)
    identity = SimpleNamespace(id='synthetic', role='admin')
    monkeypatch.setattr(access, 'load_access_settings', lambda: settings)
    monkeypatch.setattr(access, 'current_session', lambda *args: None if identity.id is None else (identity, SimpleNamespace()))
    previous = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = lambda: fixture.db
    # Deliberately do not enter TestClient: lifespan would run app startup seeds.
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
def test_inherited_admin_gate_no_store(fixture, client, mode, enabled, role, user, status):
    value, settings, identity = client
    settings.mode, settings.admin_enabled, identity.role, identity.id = mode, enabled, role, user
    response = value.get('/api/v1/admin/knowledge/evidence-candidates')
    assert response.status_code == status and response.headers['cache-control'] == 'no-store'


@pytest.mark.parametrize('query', ['?document=bad', '?token=unknown', '?document=', '?token=',
    '?document=00000000000000000000000000000000'])
def test_http_parameter_rejection(client, query):
    response = client[0].get('/api/v1/admin/knowledge/evidence-candidates' + query)
    assert response.status_code == 422


def test_no_write_endpoint_added(client):
    assert client[0].post('/api/v1/admin/knowledge/evidence-candidates', json={}).status_code == 405


def test_concurrent_heads_share_one_statement_snapshot():
    output = Path(__file__).resolve().parents[2] / 'output/test-runs'
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='evidence-wal-', dir=output) as directory:
        engine = create_engine('sqlite:///' + (Path(directory) / 'fresh.sqlite').as_posix())
        with engine.begin() as conn:
            conn.exec_driver_sql('PRAGMA journal_mode=WAL')
        Base.metadata.create_all(engine)
        with Session(engine) as writer:
            corpus, entries = seed_candidates(writer)
            f = SimpleNamespace(db=writer, entries=entries)
            add_head(f, 0)
            add_head(f, 1)
        changed = False
        def concurrent_change(conn, cursor, statement, *args):
            nonlocal changed
            if changed or not statement.lstrip().startswith('SELECT'):
                return
            changed = True
            with Session(engine) as writer:
                for entry in entries[:2]:
                    head = writer.get(AnnotationHead, entry['annotation_id'])
                    head.version = 3
                    head.payload = {**head.payload, 'version': 3, 'status': 'DRAFT'}
                writer.commit()
        event.listen(engine, 'after_cursor_execute', concurrent_change)
        with Session(engine) as reader:
            before = evidence.evidence_candidates(reader)
        with Session(engine) as reader:
            after = evidence.evidence_candidates(reader)
        assert [item['annotation_version'] for item in before['items'][:2]] == [2, 2]
        assert [item['annotation_version'] for item in after['items'][:2]] == [3, 3]
        assert changed
        engine.dispose()


def test_full_public_seed_evidence_does_not_fill_any_of_4012_gloss_citation_gaps():
    engine = create_engine('sqlite:///:memory:')
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        seed_knowledge(db)
        db.commit()
        before = db.scalar(select(func.count()).select_from(KnowledgeOccurrence).where(KnowledgeOccurrence.kind == 'ANNOTATION'))
        response = evidence.evidence_candidates(db)
        assert before == 4012 and response['summary']['available'] == 16
        assert db.scalar(select(func.count()).select_from(AnnotationHead)) == 0
        assert db.scalar(select(func.count()).select_from(AnnotationRevision)) == 0
        assert db.scalar(select(func.count()).select_from(KnowledgeOccurrence).where(KnowledgeOccurrence.kind == 'ANNOTATION')) == before
        print('PUBLIC_SEED_EVIDENCE', json.dumps(response['summary'], ensure_ascii=False))
    engine.dispose()
