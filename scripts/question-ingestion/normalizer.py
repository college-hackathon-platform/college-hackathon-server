import hashlib
import html
import re
from html.parser import HTMLParser


class _PlainTextParser(HTMLParser):
    _BLOCK_TAGS = {
        "address", "article", "blockquote", "br", "dd", "div", "dl", "dt",
        "h1", "h2", "h3", "h4", "h5", "h6", "hr", "li", "ol", "p",
        "pre", "section", "table", "td", "th", "tr", "ul",
    }
    _DROP_TAGS = {"iframe", "object", "script", "style", "svg"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.drop_depth = 0

    def handle_starttag(self, tag, attrs):
        del attrs
        tag = tag.lower()
        if tag in self._DROP_TAGS:
            self.drop_depth += 1
        elif not self.drop_depth and tag in self._BLOCK_TAGS:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in self._DROP_TAGS and self.drop_depth:
            self.drop_depth -= 1
        elif not self.drop_depth and tag in self._BLOCK_TAGS:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.drop_depth:
            self.parts.append(data)


def strip_unsafe_markup(value):
    parser = _PlainTextParser()
    parser.feed(str(value or ""))
    parser.close()
    return html.unescape("".join(parser.parts)).replace("\x00", "")


def normalize_text(value):
    text = strip_unsafe_markup(value).replace("\r\n", "\n").replace("\r", "\n")
    text = "".join(char for char in text if char == "\n" or char == "\t" or ord(char) >= 32)
    lines = [line.rstrip() for line in text.split("\n")]
    text = re.sub(r"\n{3,}", "\n\n", "\n".join(lines))
    return text.strip()


def normalize_title(value):
    return re.sub(r"\s+", " ", normalize_text(value)).strip()


def extract_formats(statement):
    heading = re.compile(r"(?im)^\s*(Input(?:\s+Format)?|Output(?:\s+Format)?|Constraints)\s*:?\s*$")
    matches = list(heading.finditer(statement))
    sections = {}
    if not matches:
        return statement, "", "", ""

    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(statement)
        key = match.group(1).lower().split()[0]
        sections[key] = statement[match.end():end].strip()

    if not sections.get("input") or not sections.get("output"):
        return statement, "", "", ""

    cleaned_statement = normalize_text(statement[:matches[0].start()])
    return (
        cleaned_statement or statement,
        sections.get("input", ""),
        sections.get("output", ""),
        sections.get("constraints", ""),
    )


_TAG_ALIASES = {
    "binary search": "Binary Search",
    "brute force": "Brute Force",
    "constructive algorithms": "Constructive Algorithms",
    "data structures": "Data Structures",
    "dfs and similar": "Depth-First Search",
    "dp": "Dynamic Programming",
    "dsu": "Disjoint Set Union",
    "fft": "Fast Fourier Transform",
    "graphs": "Graphs",
    "greedy": "Greedy",
    "implementation": "Implementation",
    "math": "Math",
    "number theory": "Number Theory",
    "sortings": "Sorting",
    "strings": "Strings",
    "trees": "Trees",
    "two pointers": "Two Pointers",
}


def normalize_tags(values):
    tags = {}
    for value in values or []:
        tag = re.sub(r"\s+", " ", normalize_text(value)).strip()
        if not tag:
            continue
        normalized = _TAG_ALIASES.get(tag.casefold(), tag.title())
        tags[normalized.casefold()] = normalized[:80]
    return sorted(tags.values(), key=str.casefold)


def content_hash(title, statement, input_format="", output_format="", constraints=""):
    fields = [normalize_title(title), *(normalize_text(value) for value in (
        statement, input_format, output_format, constraints,
    ))]
    canonical = "\n\u241e\n".join(fields)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def slugify(value, suffix=""):
    slug = re.sub(r"[^a-z0-9]+", "-", normalize_title(value).lower()).strip("-")
    slug = slug or "coding-question"
    if suffix:
        slug = f"{slug[:220 - len(suffix) - 1]}-{suffix}"
    return slug[:220].strip("-")
