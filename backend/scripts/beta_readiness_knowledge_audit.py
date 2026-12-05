"""Reproducible public-seed audit in a disposable copied workspace only.

No database/path argument is accepted. The launcher imports no application or
configuration; its worker seeds only four knowledge tables in new in-memory
SQLite. The result is NOT an audit of production or of actual teacher work.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
from unicodedata import category


VERSION = "beta-readiness-knowledge-v1"
ROOT = Path(__file__).resolve().parents[2]
COUNTS = ("annotations", "covered_positions", "missing_positions", "lexical_positions", "codepoint_positions",
          "meaning_present", "missing_meaning", "contextual", "stable", "invalid_variability", "draft",
          "signed_approved", "unknown_status", "missing_citation", "missing_source_url", "both_source_fields_present",
          "invalid_positions", "invalid_head", "cross_document_token_candidates", "other_context_candidates")


def _nonblank(value):
    return isinstance(value, str) and bool(value.strip())


def audit_database(db, corpus):
    """One current-version row snapshot, no seed/flush/commit or learning tables.

    A caller must supply its own synthetic session. The public CLI never accepts
    a real database, and the launcher executes this only inside its fresh copy.
    """
    from sqlalchemy import select
    from backend.db.knowledge import document_id
    from backend.db.models import ReadingDocument, KnowledgeOccurrence, AnnotationHead
    ids = {document_id(source, context): (source, context) for source, context in corpus.items()}
    query = select(ReadingDocument.id.label("doc_id"), ReadingDocument.source,
        KnowledgeOccurrence.id, KnowledgeOccurrence.paragraph_index, KnowledgeOccurrence.start, KnowledgeOccurrence.end,
        KnowledgeOccurrence.surface, KnowledgeOccurrence.sense_key, KnowledgeOccurrence.meaning,
        KnowledgeOccurrence.variability, AnnotationHead.annotation_id.label("head_id"),
        AnnotationHead.version.label("head_version"), AnnotationHead.payload)
    query = query.select_from(ReadingDocument).outerjoin(KnowledgeOccurrence, (KnowledgeOccurrence.document_id == ReadingDocument.id)
                           & (KnowledgeOccurrence.kind == "ANNOTATION"))\
                 .outerjoin(AnnotationHead, AnnotationHead.annotation_id == KnowledgeOccurrence.id)\
                 .where(ReadingDocument.id.in_(list(ids))).order_by(ReadingDocument.source, KnowledgeOccurrence.id)
    with db.no_autoflush:
        rows = list(db.execute(query).mappings())
    groups = defaultdict(list)
    present = set()
    for row in rows:
        present.add(row["doc_id"])
        if row["id"] is not None:
            groups[row["doc_id"]].append(row)
    token_documents, key_documents, token_rows, key_rows = defaultdict(set), defaultdict(set), defaultdict(list), defaultdict(list)
    for row in rows:
        if row["id"] is None:
            continue
        token_documents[row["surface"]].add(row["doc_id"])
        token_rows[row["surface"]].append(row)
        if _nonblank(row["sense_key"]):
            key_documents[row["sense_key"]].add(row["doc_id"])
            key_rows[row["sense_key"]].append(row)
    documents = []
    for docid, (source, context) in sorted(ids.items(), key=lambda pair: (pair[1][0], pair[0])):
        paragraphs = context["paragraphs"]
        lexical = {(p, i) for p, paragraph in enumerate(paragraphs) for i, char in enumerate(paragraph) if category(char)[0] in "LN"}
        counts = Counter({key: 0 for key in COUNTS})
        counts.update(lexical_positions=len(lexical), codepoint_positions=sum(map(len, paragraphs)))
        covered = set()
        for row in groups[docid]:
            counts["annotations"] += 1
            p, start, end = row["paragraph_index"], row["start"], row["end"]
            valid = (all(type(v) is int for v in (p, start, end)) and 0 <= p < len(paragraphs)
                     and 0 <= start < end <= len(paragraphs[p]) and paragraphs[p][start:end] == row["surface"])
            if valid:
                covered.update((p, i) for i in range(start, end) if (p, i) in lexical)
            else:
                counts["invalid_positions"] += 1
            payload = row["payload"] if row["head_id"] is not None else {
                "meaning": row["meaning"], "variability": row["variability"], "citation": "",
                "source_url": context.get("source_url", ""), "status": "DRAFT"}
            valid_head = row["head_id"] is None or (isinstance(payload, dict) and type(row["head_version"]) is int
                and 0 <= row["head_version"] <= 2**53 - 1 and type(payload.get("version")) is int
                and payload["version"] == row["head_version"])
            if not valid_head:
                counts["invalid_head"] += 1
                payload = {}  # Corrupt effective head is not a license to use seed approval.
            counts["meaning_present" if _nonblank(payload.get("meaning")) else "missing_meaning"] += 1
            variability = payload.get("variability")
            counts["contextual" if variability == "CONTEXTUAL" else "stable" if variability == "STABLE" else "invalid_variability"] += 1
            status = payload.get("status")
            counts["draft" if status == "DRAFT" else "signed_approved" if status == "APPROVED" else "unknown_status"] += 1
            citation, url = _nonblank(payload.get("citation")), _nonblank(payload.get("source_url"))
            counts["missing_citation"] += not citation
            counts["missing_source_url"] += not url
            counts["both_source_fields_present"] += citation and url
            counts["cross_document_token_candidates"] += len(token_documents[row["surface"]]) > 1
            candidates = {other["id"]: other for other in (*token_rows[row["surface"]], *key_rows.get(row["sense_key"], ()))}
            other_context = any(other["id"] != row["id"] and not (other["doc_id"] == docid
                and other["paragraph_index"] == p and other["start"] < end and other["end"] > start) for other in candidates.values())
            counts["other_context_candidates"] += other_context
        counts["covered_positions"] = len(covered)
        counts["missing_positions"] = len(lexical - covered)
        documents.append({"id": docid, "source": source, "extent": context.get("extent", "EXCERPT"),
                          "present_in_synthetic_db": docid in present, **dict(counts)})
    totals = {key: sum(document[key] for document in documents) for key in COUNTS}
    totals["documents"] = len(documents)
    return {"version": VERSION, "scope": "PUBLIC_SEED_FRESH_SYNTHETIC_NOT_PRODUCTION", "totals": totals,
            "documents": documents, "sense_statistics": {"distinct_tokens": len(token_rows), "distinct_keys": len(key_rows),
                "keys_shared_across_documents": sum(len(value) > 1 for value in key_documents.values()),
                "tokens_shared_across_documents": sum(len(value) > 1 for value in token_documents.values())},
            "boundary": {"field_presence_is_scholarly_verification": False, "signed_status_is_teacher_identity_verified": False,
                         "same_key_is_verified_equivalence": False, "source_url_is_interpretation_citation": False,
                         "production_database_read": False, "automatic_approval_or_merge": False}}


def fresh_seed_report():
    from sqlalchemy import create_engine, select, func
    from sqlalchemy.orm import Session
    from backend.db.session import Base
    from backend.db.models import ReadingDocument, KnowledgeOccurrence, AnnotationHead, AnnotationRevision
    from backend.db.knowledge import current_corpus, seed_knowledge, knowledge_lookup
    from backend.db.knowledge_evidence import evidence_candidates
    from backend.domain.knowledge_annotations import ANNOTATIONS
    corpus = current_corpus()
    engine = create_engine("sqlite:///:memory:")
    tables = [ReadingDocument.__table__, KnowledgeOccurrence.__table__, AnnotationHead.__table__, AnnotationRevision.__table__]
    Base.metadata.create_all(engine, tables=tables)
    try:
        with Session(engine, autoflush=False) as db:
            seed_knowledge(db, ANNOTATIONS, corpus)
            db.commit()  # New in-memory fixture only, never an existing store.
            result = audit_database(db, corpus)
            candidates = evidence_candidates(db)
            result["evidence_catalog"] = {**candidates["summary"], "status": "ORIGINAL_CONTEXT_CANDIDATES_NOT_INTERPRETATION_SOURCES"}
            result["extent_counts"] = dict(sorted(Counter(context["extent"] for context in corpus.values()).items()))
            first = candidates["items"][0]
            lookup = knowledge_lookup(db, {"source": first["source"], "reading_context": corpus[first["source"]]},
                                      first["paragraph_index"], first["start"], first["end"])
            result["lookup_probe"] = {"status": lookup["status"], "annotation_statuses": sorted({a["status"] for a in lookup["annotations"]}),
                                      "related_statuses": sorted({a.get("status", "UNKNOWN") for a in lookup["related"]["items"]}),
                                      "related_are_curated_dictionary_evidence": False}
            result["synthetic_head_count"] = db.scalar(select(func.count()).select_from(AnnotationHead))
            return result
    finally:
        engine.dispose()


def run_audit():
    # Read only the existing public-source QA copier. It imports no settings/app.
    spec = importlib.util.spec_from_file_location("public_readiness_qa", ROOT / "backend/scripts/mobile_browser_qa.py")
    qa = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(qa)
    files = [*sorted((ROOT / "backend/domain").glob("knowledge_annotations*.py")),
             *(ROOT / name for name in ("backend/db/seed.py", "backend/domain/reading_context.py", "backend/domain/reading_materials.py",
                "backend/domain/knowledge.py", "backend/domain/knowledge_evidence.py", "backend/db/knowledge.py",
                "backend/db/annotation_review.py", "backend/db/knowledge_evidence.py"))]
    with qa.prepared_workspace(source_root=ROOT) as (directory, environment):
        target = directory / "backend/scripts/beta_readiness_knowledge_audit.py"
        target.parent.mkdir(parents=True, exist_ok=True)
        qa._regular(Path(__file__))
        with Path(__file__).open("rb") as source, target.open("xb") as destination:
            shutil.copyfileobj(source, destination)
        source_hashes = {}
        for original in files:
            path = directory / original.relative_to(ROOT)
            qa._regular(path)
            source_hashes[original.relative_to(ROOT).as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
        environment["PYTHONIOENCODING"] = "utf-8"
        child = subprocess.run([sys.executable, "-X", "utf8", "-m", "backend.scripts.beta_readiness_knowledge_audit", "--worker"],
            cwd=directory, env=environment, capture_output=True, text=True, encoding="utf-8", timeout=60)
        if child.returncode != 0:
            raise ValueError("READINESS_SYNTHETIC_WORKER_FAILED")
        result = json.loads(child.stdout)
    result["public_source_sha256"] = source_hashes
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--worker", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    if args.worker:
        import os
        here = Path.cwd().resolve()
        expected = "sqlite:///" + (here / "qa.db").as_posix()
        if (here != ROOT.resolve() or not here.name.startswith("wenyan-mobile-qa-") or (here / "backend/.env").exists()
                or os.environ.get("WENYAN_DATABASE_URL") != expected or os.environ.get("WENYAN_AI_ENABLED") != "0"
                or os.environ.get("WENYAN_COLLABORATION_ENABLED") != "0"):
            raise ValueError("READINESS_FRESH_WORKSPACE_REQUIRED")
        result = fresh_seed_report()
    else:
        result = run_audit()
    print(json.dumps(result, ensure_ascii=False, sort_keys=True, indent=2))


if __name__ == "__main__":
    main()
