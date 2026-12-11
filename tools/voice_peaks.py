"""把真人录音的能量包络算成前端能直接画的 JSON。

波形出现在开盖页上，只有一种情况下有意义：它是这段声音自己的形状。
所以这里不做平滑、不做补框 —— 静音就是 0，犹豫就是凹陷。
"""
import json
import sys
import wave
from pathlib import Path

import numpy as np

BUCKET_MS = 50
ROOT = Path(__file__).resolve().parent.parent


def peaks(src: Path, dst: Path) -> dict:
    with wave.open(str(src), "rb") as w:
        rate = w.getframerate()
        n = w.getnframes()
        raw = w.readframes(n)
    audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    step = max(1, int(rate * BUCKET_MS / 1000))
    usable = (len(audio) // step) * step
    buckets = audio[:usable].reshape(-1, step)
    rms = np.sqrt(np.mean(buckets ** 2, axis=1))
    peak = float(rms.max()) or 1.0
    norm = np.clip(rms / peak, 0.0, 1.0)
    payload = {
        "bucket_ms": BUCKET_MS,
        "sample_rate": rate,
        "duration_s": round(n / rate, 3),
        "rms_peak": round(peak, 6),
        "peaks": [round(float(x), 4) for x in norm],
    }
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    return payload


if __name__ == "__main__":
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "assets" / "voice-sample-clean.wav"
    dst = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT / "dist" / "assets" / "voice-peak.json"
    p = peaks(src, dst)
    v = np.array(p["peaks"], dtype=np.float32)
    print(f"src={src.name} buckets={len(v)} dur={p['duration_s']}s rms_peak={p['rms_peak']}")
    print(f"norm: mean={v.mean():.3f} median={np.median(v):.3f} p10={np.percentile(v,10):.3f} max={v.max():.3f}")
    print(f"below 0.10: {int((v < 0.10).sum())} buckets ({(v < 0.10).mean()*100:.1f}%) = {int((v < 0.10).sum())*BUCKET_MS}ms")
    print(f"written={dst} bytes={dst.stat().st_size}")
