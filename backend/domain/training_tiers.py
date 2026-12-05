"""Trial task labels, not calibrated difficulty or formal learner grades.

Only the complete corrected public seed pair can receive a trial label. A
teacher's changed question/context, an imported lesson or a draft is never
silently promoted by a similar title, difficulty or existing L-level.
"""
from __future__ import annotations

from .editorial import content_fingerprint
from .training_rounds import ROUND_POLICY_VERSION, RoundCandidate, select_candidates


TIER_SCHEMA_VERSION = "training-tiers-v1"
TIER_DEFINITIONS = (
    ("T1", "定位入境", "先找到谁在做什么，读准本句的基本词义。"),
    ("T2", "连句判义", "把相邻句连起来，用人物与前后关系判断词义。"),
    ("T3", "通段回验", "先试行词义回验子集，将判断放回语境检查。"),
    ("T4", "跨篇辨迁", "比较不同作品的用法，避免机械搬用解释。"),
    ("T5", "综合研读", "综合词句与篇章关系，辨明证据和推断的边界。"),
)
_SEED_FINGERPRINTS = {
    "lesson-senior-gui-01": "39ef46c563ac776f4f62c814d3e3f1902582c0b090e3b81f848b1920bd692778",
    "lesson-senior-qiong-01": "d0a2cc3ffbaa4493997dbcfab744bfe88c9471edb0db02c6827def457d5bef7e",
    "lesson-senior-jia-01": "7b218715d625102059ab7de7aff1e60cf1329161d0992ed57b31f44203b5ff9e",
    "lesson-senior-yi-01": "3f0c4470db95734f301c49cb49c7b6a81b444aebd25df2a8ae8f4e72f4dc8696",
}
_TRIAL_LESSONS = {
    "T1": frozenset({"lesson-senior-yi-01"}),
    "T2": frozenset({"lesson-senior-yi-01", "lesson-senior-jia-01", "lesson-senior-qiong-01"}),
    "T3": frozenset({"lesson-senior-gui-01", "lesson-senior-jia-01", "lesson-senior-qiong-01"}),
}


def tier_policy(tier: str | None) -> str:
    if tier is None:
        return ROUND_POLICY_VERSION
    if tier not in _TRIAL_LESSONS:
        raise ValueError("TRAINING_TIER_UNAVAILABLE")
    return f"{ROUND_POLICY_VERSION}:tier:{tier}"


def policy_tier(policy: str) -> str | None:
    return next((tier for tier in _TRIAL_LESSONS if policy == tier_policy(tier)), None)


def candidates_for_tier(candidates: list[RoundCandidate], tier: str) -> list[RoundCandidate]:
    tier_policy(tier)  # Reject unknown/planned labels even for an empty pool.
    accepted = []
    for candidate in candidates:
        if candidate.lesson_id not in _TRIAL_LESSONS[tier]:
            continue
        content = candidate.content
        core = {key: value for key, value in content.items() if key not in {"transfer", "summary"}}
        try:
            fingerprint = content_fingerprint({}, {"CORE": core, "TRANSFER": content["transfer"]})
        except (KeyError, TypeError, ValueError):
            continue
        if fingerprint == _SEED_FINGERPRINTS[candidate.lesson_id]:
            accepted.append(candidate)
    return accepted


def tier_catalog(candidates: list[RoundCandidate]) -> dict:
    tiers = []
    for tier, title, objective in TIER_DEFINITIONS:
        pool = candidates_for_tier(candidates, tier) if tier in _TRIAL_LESSONS else []
        can_start = False
        if tier in _TRIAL_LESSONS:
            try:
                select_candidates(pool)
                can_start = True
            except ValueError:
                pass
        status = ("TRIAL_AVAILABLE" if can_start else "INSUFFICIENT_MATERIAL") if tier in _TRIAL_LESSONS else "PLANNED"
        message = ("试行任务标签，尚未校准难度或完成人工教研审核；不产生正式能力等级。"
            if can_start else "已发布的匹配材料不足六个不同作品，暂不开放，不用草稿凑数。")
        if tier not in _TRIAL_LESSONS:
            message = "规划中；题型、量表和人工校准未就绪，暂不开放。"
        tiers.append({"id": tier, "title": title, "objective": objective, "status": status,
            "can_start": can_start, "eligible_pair_count": len(pool),
            "distinct_work_count": len({work for row in pool for work in row.works}),
            "required_work_count": 6, "formal_ready": False, "message": message})
    return {"schema_version": TIER_SCHEMA_VERSION, "tiers": tiers}
