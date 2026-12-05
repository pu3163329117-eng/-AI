"""Six distinct works per round, without replacing the two-stage state machine.

Aliases and editions are resolved by the shared corpus registry, never by a
title hash. Unknown texts are ineligible rather than silently counted twice.
"""
from __future__ import annotations

from dataclasses import dataclass
from random import SystemRandom


ROUND_POLICY_VERSION = "six-distinct-works-v1"
QUESTION_COUNT = 6
GROUP_COUNT = 3


@dataclass(frozen=True)
class RoundCandidate:
    lesson_id: str
    works: tuple[str, str]
    content: dict
    metadata: dict


def select_candidates(candidates: list[RoundCandidate], randomizer=None) -> list[RoundCandidate]:
    """Backtrack rather than greedily declaring a valid matching impossible.

    The caller supplies eligible, same-level, published lessons. Three disjoint
    pairs give six different works; retrying a question is not a seventh work.
    """
    pool = (randomizer or SystemRandom()).sample(candidates, k=len(candidates))

    def search(start: int, selected: list[RoundCandidate], used: set[str]):
        if len(selected) == GROUP_COUNT:
            return selected
        if len(pool) - start < GROUP_COUNT - len(selected):
            return None
        for index in range(start, len(pool)):
            candidate = pool[index]
            works = set(candidate.works)
            if len(works) != 2 or works & used:
                continue
            found = search(index + 1, [*selected, candidate], used | works)
            if found is not None:
                return found
        return None

    chosen = search(0, [], set())
    if chosen is None:
        raise ValueError("ROUND_MATERIAL_INSUFFICIENT")
    return chosen


def question_progress(snapshots: list[dict]) -> tuple[int, int | None]:
    """Only stored validation/completion flags advance the displayed progress."""
    completed = 0
    current = None
    for index, snapshot in enumerate(snapshots):
        if snapshot.get("completed"):
            completed += 2
            continue
        stage = snapshot.get("stage")
        if stage == "TRANSFER":
            completed += 1 + int(bool(snapshot.get("summary_ready")))
        elif snapshot.get("transfer_ready"):
            completed += 1
        if current is None:
            current = index * 2 + (2 if stage == "TRANSFER" else 1)
    return completed, current
