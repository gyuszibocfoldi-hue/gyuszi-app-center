import json
import re
import tempfile
import urllib.request
from collections import defaultdict
from pathlib import Path

import ctranslate2
import sentencepiece

# MIT-licensed M2M-100, converted to the CTranslate2 INT8 format.
REVISION = "71ff251591f41fa743595db5577a144460d77296"
MODEL_URL = "https://huggingface.co/mydubber-org/m2m100-418M-ct2-int8/resolve/" + REVISION + "/"
MODEL_DIR = Path.home() / ".cache" / "gyuszi-munka-m2m" / REVISION
FILES = {"config.json": 20_000, "shared_vocabulary.json": 5_000_000,
         "sentencepiece.bpe.model": 5_000_000, "model.bin": 530_000_000}


def download_model():
    if all((MODEL_DIR / name).is_file() for name in FILES):
        return
    MODEL_DIR.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=MODEL_DIR.parent) as staging:
        ready = Path(staging) / "ready"
        ready.mkdir()
        for filename, cap in FILES.items():
            request = urllib.request.Request(MODEL_URL + filename, headers={"User-Agent": "GyusziAppCenter/1.0"})
            size = 0
            with urllib.request.urlopen(request, timeout=90) as response, (ready / filename).open("wb") as file:
                while chunk := response.read(1024 * 1024):
                    size += len(chunk)
                    if size > cap:
                        raise ValueError("A fordítómodell meghaladta a méretkorlátot.")
                    file.write(chunk)
            if not size or (filename == "model.bin" and size < 100_000_000):
                raise ValueError(f"Hiányos fordítói adatfájl: {filename}.")
        ready.rename(MODEL_DIR)


def translate_titles(rows):
    pending = defaultdict(list)
    for row in rows:
        code = row["lang"]
        if not row.get("titleHu") and re.fullmatch(r"[a-z]{2}", code) and code != "hu":
            pending[(code, row["title"])].append(row)
    if not pending:
        return
    try:
        download_model()
        dictionary = set(json.loads((MODEL_DIR / "shared_vocabulary.json").read_text(encoding="utf-8")))
        runtime = ctranslate2.Translator(str(MODEL_DIR), device="cpu", compute_type="int8", intra_threads=4)
        tokenizer = sentencepiece.SentencePieceProcessor(model_file=str(MODEL_DIR / "sentencepiece.bpe.model"))
        requests = [(code, title) for code, title in pending if f"__{code}__" in dictionary]
        encoded = [[f"__{code}__", *tokenizer.encode(title, out_type=str), "</s>"] for code, title in requests]
        result = runtime.translate_batch(encoded, target_prefix=[["__hu__"]] * len(encoded), max_batch_size=1800,
                                         batch_type="tokens", beam_size=2, max_decoding_length=120, replace_unknowns=True)
        count = 0
        for request, prediction in zip(requests, result):
            pieces = prediction.hypotheses[0]
            translated = " ".join(tokenizer.decode(pieces[1:] if pieces[:1] == ["__hu__"] else pieces).split())[:300]
            if translated and translated != "<unk>":
                for row in pending[request]:
                    row["titleHu"] = translated
                    count += 1
        print(f"{count} magyar cím készült, {len(rows)} ajánlatból.", flush=True)
    except (ValueError, OSError, RuntimeError, TypeError) as error:
        print(f"A fordítás most nem érhető el: {error}", flush=True)
