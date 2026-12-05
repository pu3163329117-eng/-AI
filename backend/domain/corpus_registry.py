"""Public reading registry and stable, conservative work identities.

IDs are independent of punctuation, document hashes and question versions.
Different Analects chapters remain one work for cross-article round selection.
Unknown editorial labels are not assigned a guessed identity.
"""
from __future__ import annotations

from .reading_materials import REFERENCE_MATERIALS

WORK_IDS = {
    "《宋史·范仲淹传》": "songshi-fanzhongyan",
    "《论语·述而》": "lunyu", "《论语·颜渊》": "lunyu",
    "《岳阳楼记》": "yueyanglou-ji", "《桃花源记》": "taohuayuan-ji",
    "《山行》": "shanxing-dumu", "《晏子春秋·内篇杂下》": "yanzi-chunqiu",
    "《滕王阁序》": "tengwangge-xu", "《孟子·尽心上》": "mengzi",
    "《劝学》": "xunzi-quanxue", "《送东阳马生序》": "songdongyang-masheng-xu",
    "《师说》": "shishuo", "《核舟记》": "hezhou-ji",
    "《陋室铭》": "loushi-ming", "《爱莲说》": "ailian-shuo",
    "《诫子书》": "jiezishu-zhuge", "《卖油翁》": "maiyouweng",
    "《答谢中书书》": "daxie-zhongshu-shu", "《与朱元思书》": "yu-yuansi-shu",
    "《与宋元思书》": "yu-yuansi-shu",
}


def canonical_work_id(source: str) -> str | None:
    return WORK_IDS.get(source)


def registered_corpus() -> dict[str, dict]:
    """Return fresh canonical public contexts, without DB or seed imports."""
    from .reading_context import reading_context_for

    # Yueyang has an older canonical context in reading_context; retain its
    # exact immutable payload instead of silently moving/changing that version.
    sources = [*REFERENCE_MATERIALS, "《岳阳楼记》"]
    return {source: reading_context_for({"source": source, "passage": ""}) for source in sources}
