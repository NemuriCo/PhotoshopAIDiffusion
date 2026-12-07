"""Translate Chinese prompt fragments through the ComfyUI-local Argos provider."""

import asyncio
import re
from collections import OrderedDict
from urllib.parse import quote

HAN = re.compile(r"[\u3400-\u9fff]")
LANGUAGE_DIRECTIVE = re.compile(r"\blang:(zh|en)\b", re.IGNORECASE)
CJK_SEPARATORS = {"，": ", ", "、": ", ", "；": "; ", "。": ". ", "！": "! ", "？": "? "}
SYNTAX = re.compile(
    r"(<[^<>]+>|embedding:[^\s,，、；。！？]+|[A-Za-z0-9_]+(?:[./'-][A-Za-z0-9_]+)*"
    r"(?: +[A-Za-z0-9_]+(?:[./'-][A-Za-z0-9_]+)*)*|[(){}\[\]:,;\n]|[，、；。！？][ \t]*)",
    re.IGNORECASE,
)


def join_fragments(parts):
    result = []
    for part in parts:
        if not part:
            continue
        if result and re.match(r"[A-Za-z0-9]",part[0]) and re.match(r"[A-Za-z0-9]",result[-1][-1]):
            result.append(" ")
        result.append(part)
    return "".join(result)


class PromptTranslator:
    def __init__(self):
        self.cache = OrderedDict()
        self.lock = asyncio.Lock()
        self.verified = set()

    def status(self, client):
        codes = {item.code.lower() for item in client.features.languages}
        node = "ETN_Translate" in client.models.node_inputs
        return {"node": node, "available": node and "zh" in codes,
                "dependency": "missing" if "not installed" in codes else "found" if "zh" in codes else "unknown",
                "languagePack": "verified" if "zh" in self.verified else "unverified"}

    async def translate(self, client, text, language, *, prepare=False):
        if language != "zh" or not text:
            return text
        if not HAN.search(text) and not LANGUAGE_DIRECTIVE.search(text):
            return text
        pieces = LANGUAGE_DIRECTIVE.split(text)
        mode = language
        output = []
        for index, piece in enumerate(pieces):
            if index % 2:
                mode = piece.lower()
            elif mode == "zh":
                tokens = SYNTAX.split(piece)
                parts = []
                for token_index, part in enumerate(tokens):
                    if token_index % 2 == 0 and HAN.search(part):
                        part = await self._fragment(client, part, prepare)
                    elif part and part[0] in CJK_SEPARATORS:
                        part = CJK_SEPARATORS[part[0]]
                        if token_index == len(tokens) - 2 and not tokens[-1]:
                            part = part.rstrip()
                    parts.append(part)
                output.append(join_fragments(parts))
            else:
                output.append(piece)
        return join_fragments(output)

    async def _fragment(self, client, fragment, prepare):
        text = fragment.strip()
        start = fragment[:len(fragment)-len(fragment.lstrip())]
        end = fragment[len(fragment.rstrip()):]
        async with self.lock:
            if text in self.cache:
                self.cache.move_to_end(text)
                return start + self.cache[text] + end
            status = self.status(client)
            if not status["available"]:
                raise ValueError("中文提示词翻译不可用。请在连接设置中检测 ComfyUI 翻译节点与 Argos 依赖，或切换为原文。")
            if not prepare and "zh" not in self.verified:
                raise ValueError("请先点击「查看译文」验证中文语言包，或切换为原文后再生成。")
            try:
                translated = await client._get("api/etn/translate/zh/" + quote(text, safe=""), timeout=75)
            except Exception as error:
                raise ValueError("中文提示词翻译失败。请检查 ComfyUI 中的 Argos 中文语言包，或切换为原文。") from error
            translated = translated.strip() if isinstance(translated, str) else ""
            if not text.endswith((".", "!", "?")):
                translated = translated.rstrip(".!?")
            if not translated or translated == text:
                raise ValueError("翻译服务未返回英文译文，请检查中文语言包或切换为原文。")
            self.verified.add("zh")
            self.cache[text] = translated
            if len(self.cache) > 256:
                self.cache.popitem(last=False)
            return start + self.cache[text] + end
