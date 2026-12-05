"""Small learner-facing projection of a published lesson's opening text."""
import re

from .reading_context import reading_context_for


def reading_library_fields(core, points):
    tags = points if isinstance(points, list) else []
    result = {
        "reading_genre": "", "opening_line": "", "opening_scope": "",
        "study_points": list(dict.fromkeys(tag.strip() for tag in tags if isinstance(tag, str) and tag.strip())),
    }
    if not isinstance(core, dict) or not all(isinstance(core.get(k), str) and core[k].strip() for k in ("source", "passage")):
        return result
    context = reading_context_for(core)
    first = context["paragraphs"][0].strip()
    # Keep a closing quotation mark with its sentence. A long opening is clipped
    # so an entire unpunctuated chapter never travels in the catalogue response.
    match = re.search(r"[。！？!?][”’」』]*", first)
    sentence = first[:match.end()] if match else first
    result.update(
        reading_genre=context["era"].partition("·")[2].strip(),
        opening_line=sentence if len(sentence) <= 100 else sentence[:99] + "…",
        opening_scope=context["extent"],
    )
    return result
