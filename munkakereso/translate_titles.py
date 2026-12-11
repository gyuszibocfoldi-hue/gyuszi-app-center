import io
import json
import re
import shutil
import tempfile
import urllib.parse
import urllib.request
import zipfile
from collections import defaultdict
from functools import lru_cache
from pathlib import Path, PurePosixPath

import ctranslate2
import sentencepiece

INDEX = "https://raw.githubusercontent.com/argosopentech/argospm-index/main/index.json"
MODELS = Path.home() / ".cache" / "gyuszi-munka-models"
LIMIT = 180_000_000


def fetch(url, limit=LIMIT):
    req = urllib.request.Request(url, headers={"User-Agent": "GyusziAppCenter/1.0"})
    with urllib.request.urlopen(req, timeout=35) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise ValueError("A fordítómodell meghaladta a méretkorlátot.")
    return data


def extract_model(data, destination, source, target):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        metadata = next(path for path in archive.namelist() if re.fullmatch(r"[^/]+/metadata\.json", path))
        fields = json.loads(archive.read(metadata))
        if (fields.get("from_code"), fields.get("to_code")) != (source, target):
            raise ValueError("A modell nyelvpárja eltér a megadottól.")
        prefix = metadata.rsplit("/", 1)[0] + "/"
        pattern = re.compile(r"(?:metadata\.json|sentencepiece\.model|model/[\w.-]+)")
        info = [(item, item.filename.removeprefix(prefix)) for item in archive.infolist()
                if item.filename.startswith(prefix)]
        info = [(item, member) for item, member in info
                if pattern.fullmatch(member) and ".." not in PurePosixPath(member).parts]
        if sum(item.file_size for item, _ in info) > LIMIT:
            raise ValueError("Túl nagy fordítómodell.")
        for item, member in info:
            path = destination / member
            path.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(item) as original, path.open("wb") as target_file:
                shutil.copyfileobj(original, target_file)
    if not (destination / "sentencepiece.model").is_file() or not (destination / "model" / "model.bin").is_file():
        raise ValueError("A fordítómodell formátuma nem támogatott.")


@lru_cache(maxsize=1)
def packages():
    candidates = json.loads(fetch(INDEX, 3_000_000))
    return {(row["from_code"], row["to_code"]): row["links"] for row in candidates
            if row.get("type", "translate") == "translate" and len(row.get("from_code", "")) == 2
            and len(row.get("to_code", "")) == 2 and row.get("links")}


@lru_cache(maxsize=3)
def model(source, target):
    destination = MODELS / f"{source}-{target}"
    if not (destination / "model" / "model.bin").is_file():
        links = packages().get((source, target), ())
        url = next((link for link in links if urllib.parse.urlsplit(link).scheme == "https"
                    and urllib.parse.urlsplit(link).hostname in {"argos-net.com", "www.argosopentech.com"}
                    and link.endswith(".argosmodel")), "")
        if not url:
            raise ValueError(f"Nincs támogatott fordítómodell: {source}–{target}.")
        MODELS.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=MODELS) as temp:
            working = Path(temp) / "ready"
            working.mkdir()
            extract_model(fetch(url), working, source, target)
            working.rename(destination)
    metadata = json.loads((destination / "metadata.json").read_text(encoding="utf-8"))
    return (ctranslate2.Translator(str(destination / "model"), device="cpu", compute_type="int8", intra_threads=2),
            sentencepiece.SentencePieceProcessor(model_file=str(destination / "sentencepiece.model")),
            metadata.get("target_prefix", ""))


def convert(titles, source, target):
    runtime, vocabulary, prefix = model(source, target)
    encoded = vocabulary.encode(titles, out_type=str)
    result = runtime.translate_batch(encoded, target_prefix=[[prefix]] * len(encoded) if prefix else None,
                                     max_batch_size=768, batch_type="tokens", beam_size=2,
                                     max_decoding_length=150, replace_unknowns=True)
    output = []
    for prediction in result:
        pieces = prediction.hypotheses[0]
        if prefix and pieces[:1] == [prefix]:
            pieces = pieces[1:]
        output.append(" ".join(vocabulary.decode(pieces).split())[:300])
    return output


def translate_titles(rows, limit=750):
    batches = defaultdict(dict)
    ordered = sorted(rows, key=lambda row: (row.get("region") != "AT-1", row["type"] != "partner",
                                            row["country"] != "AT", row["sector"] == "egyeb"))
    for row in ordered:
        language = row["lang"]
        if not row.get("titleHu") and re.fullmatch(r"[a-z]{2}", language) and language != "hu":
            batches[language].setdefault(row["title"], []).append(row)
    count = 0
    for language, titles in batches.items():
        unique = list(titles)[:max(0, limit - count)]
        if not unique:
            break
        try:
            pairs = packages()
            if (language, "hu") in pairs:
                translated = convert(unique, language, "hu")
            else:
                english = unique if language == "en" else convert(unique, language, "en")
                translated = convert(english, "en", "hu")
        except (ValueError, OSError, RuntimeError, StopIteration, zipfile.BadZipFile) as error:
            print(f"Fordítás ({language}): {error}", flush=True)
            continue
        for original, title in zip(unique, translated):
            if title:
                for row in titles[original]:
                    row["titleHu"] = title
                count += 1
    print(f"{count} új magyar címet készített a fordító.", flush=True)
