"""Six-work corpus: pure declarations and fresh in-memory preservation tests."""
from collections import Counter
from copy import deepcopy
from unicodedata import category

import pytest
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import Session

from backend.domain.corpus_registry import canonical_work_id, registered_corpus
from backend.domain.editorial import review_readiness
from backend.domain.knowledge import locate_annotation
from backend.domain.knowledge_annotations import ANNOTATIONS
from backend.domain.knowledge_annotations_expansion import ANNOTATIONS as NEW_ANNOTATIONS
from backend.domain.reading_materials_expansion import EXPANSION_MATERIALS
from backend.domain.training_content_expansion import EXPANSION_SEEDS
from backend.db.knowledge import current_corpus, knowledge_lookup, seed_knowledge
from backend.db.models import KnowledgeOccurrence, Lesson, LessonContent, ReadingDocument, TrainingSession
from backend.db.seed import seed_lessons
from backend.db.session import Base


@pytest.fixture
def fresh_db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine, expire_on_commit=False) as db:
        yield db
    engine.dispose()


@pytest.mark.parametrize("source", list(EXPANSION_MATERIALS))
def test_every_new_character_has_an_exact_contextual_word_gloss(source):
    context = registered_corpus()[source]
    rows = [a for a in NEW_ANNOTATIONS if a["source"] == source]
    covered = set()
    keys = set()
    for row in rows:
        positioned = locate_annotation(context, row)
        key = (positioned["paragraph_index"], positioned["start"], positioned["end"], positioned["sense_key"])
        assert key not in keys
        keys.add(key)
        assert len(positioned["sense_key"]) <= 160
        assert positioned["meaning"] and positioned["part_of_speech"] and positioned["reasoning"]
        assert positioned["variability"] in {"STABLE", "CONTEXTUAL"}
        assert not positioned.get("citation") and not positioned.get("reviewer")
        assert positioned.get("status", "DRAFT") == "DRAFT"
        covered.update((positioned["paragraph_index"], i) for i in range(positioned["start"], positioned["end"]))
    expected = {(p, i) for p, text in enumerate(context["paragraphs"]) for i, char in enumerate(text) if category(char)[0] in "LN"}
    assert expected <= covered


def test_declared_counts_and_registry_do_not_depend_on_lesson_usage():
    corpus = current_corpus()
    assert len(corpus) == 19
    assert len(NEW_ANNOTATIONS) == 517
    assert len(ANNOTATIONS) == 4012
    assert sum(category(ch)[0] in "LN" for s in EXPANSION_MATERIALS for p in corpus[s]["paragraphs"] for ch in p) == 646
    assert set(EXPANSION_MATERIALS) <= set(registered_corpus())


def test_stable_work_ids_aliases_and_scope_are_not_inflated():
    assert canonical_work_id("《与朱元思书》") == canonical_work_id("《与宋元思书》")
    assert canonical_work_id("《论语·述而》") == canonical_work_id("《论语·颜渊》")
    assert canonical_work_id("《与朱元思书》新版本") is None
    assert canonical_work_id("未注册的自拟题名") is None
    assert len({canonical_work_id(s) for s in EXPANSION_MATERIALS}) == 6
    assert EXPANSION_MATERIALS["《卖油翁》"]["extent"] == "EXCERPT"
    assert EXPANSION_MATERIALS["《答谢中书书》"]["extent"] == "EXCERPT"
    assert EXPANSION_MATERIALS["《与朱元思书》"]["extent"] == "EXCERPT"
    assert "慆慢" in EXPANSION_MATERIALS["《诫子书》"]["paragraphs"][0]
    assert "世人盛爱牡丹" in EXPANSION_MATERIALS["《爱莲说》"]["paragraphs"][0]


@pytest.mark.parametrize("lesson", EXPANSION_SEEDS, ids=lambda item: item["id"])
def test_new_questions_are_continuous_source_grounded_unpublished_drafts(lesson):
    assert lesson["status"] == "DRAFT"
    assert review_readiness(lesson["contents"]) == []
    core, transfer = lesson["contents"]["CORE"], lesson["contents"]["TRANSFER"]
    assert canonical_work_id(core["source"]) != canonical_work_id(transfer["source"])
    for payload in (core, transfer):
        assert payload["correct_answer"] in payload["choices"]
        assert len(set(payload["choices"])) == 3
        assert payload["variable"] in payload["passage"]
        # The exact evidence fragments are in both the displayed question and
        # canonical context; no invented example or stitched source paragraph.
        for fragment in payload["evidence"].split("、"):
            assert fragment in payload["passage"]
        assert payload["validated_feedback"] and len(payload["hints"]) == 4


def test_twenty_four_distinct_questions_four_per_work_and_four_disjoint_sets():
    questions = [p for lesson in EXPANSION_SEEDS for p in lesson["contents"].values()]
    assert len(questions) == 24
    assert len({(p["source"], p["passage"], p["variable"]) for p in questions}) == 24
    assert Counter(p["source"] for p in questions) == {source: 4 for source in EXPANSION_MATERIALS}
    for start in range(0, 12, 3):
        works = [canonical_work_id(p["source"]) for lesson in EXPANSION_SEEDS[start:start + 3] for p in lesson["contents"].values()]
        assert len(works) == len(set(works)) == 6


def test_seeding_does_not_publish_or_overwrite_authored_rows_or_old_sessions(fresh_db):
    db = fresh_db
    seed_lessons(db)
    first = EXPANSION_SEEDS[0]
    lesson = db.get(Lesson, first["id"])
    assert lesson.status == "DRAFT"
    row = db.scalar(select(LessonContent).where(LessonContent.lesson_id == lesson.id, LessonContent.stage == "CORE"))
    authored = {**row.payload, "question": "人工编辑保留"}
    row.payload = deepcopy(authored)
    lesson.title = "人工标题保留"
    lesson.status = "ARCHIVED"
    frozen = {"stage": "TRANSFER", "state_version": 4, "reading_context": {"paragraphs": ["旧版原文。"]}}
    session = TrainingSession(snapshot=deepcopy(frozen), state_version=4)
    db.add(session)
    db.commit()
    seed_lessons(db)
    db.expire_all()
    assert db.get(Lesson, lesson.id).title == "人工标题保留"
    assert db.get(Lesson, lesson.id).status == "ARCHIVED"
    assert db.get(LessonContent, row.id).payload == authored
    assert db.get(TrainingSession, session.id).snapshot == frozen
    assert db.scalar(select(func.count()).select_from(Lesson)) == 20


def test_knowledge_additive_reseed_preserves_authored_gloss_and_finds_real_other_contexts(fresh_db):
    db = fresh_db
    seed_knowledge(db)
    db.commit()
    row = db.scalar(select(KnowledgeOccurrence).where(KnowledgeOccurrence.kind == "ANNOTATION", KnowledgeOccurrence.surface == "俱", KnowledgeOccurrence.sense_key == "ju.all"))
    row.meaning = "人工词义保留"
    db.commit()
    seed_knowledge(db)
    db.commit()
    assert db.get(KnowledgeOccurrence, row.id).meaning == "人工词义保留"
    assert db.scalar(select(func.count()).select_from(ReadingDocument)) == 19
    assert db.scalar(select(func.count()).select_from(KnowledgeOccurrence).where(KnowledgeOccurrence.kind == "ANNOTATION")) == 4012
    source = "《答谢中书书》"
    context = registered_corpus()[source]
    start = context["paragraphs"][0].index("俱")
    result = knowledge_lookup(db, {"source": source, "reading_context": context}, 0, start, start + 1, limit=20)
    # Public lookup structure remains unchanged and all notes remain drafts.
    assert result["annotations"]
    assert all(item["status"] == "DRAFT" for item in result["annotations"])
    examples = result["related"]["items"]
    assert any(example["source"] == "《与朱元思书》" for example in examples)
    assert all(example["token"] in {"俱", "具"} for example in examples)
    assert all(example["relation"] == "SAME_SENSE" for example in examples)
