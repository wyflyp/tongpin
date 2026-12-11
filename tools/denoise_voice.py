#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
同频 · 语音降噪（M5′，纯 numpy 谱减，不加 scipy/noisereduce 依赖）

为什么走后期降噪：评委听的是内容，不是环境底噪。"嘴离麦克风 10cm" 带来的信噪比
收益比"找一个安静房间"大得多也现实得多，剩下的底噪交给谱减处理。

用法：
  python denoise_voice.py --in raw.wav --out clean.wav
  python denoise_voice.py --in raw.wav --out clean.wav --noise-seconds 0.5 --alpha 1.6

噪声样本取自录音开头（默认前 0.5 秒）——录制时先别说话，这一段就是噪声谱。
处理后做峰值归一化（谱减会让声音变小）。
"""
import argparse
import os
import sys
import wave

import numpy as np


def read_wav(path):
    with wave.open(path, "rb") as w:
        n_ch, sw, rate, n = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
        raw = w.readframes(n)
    if sw != 2:
        raise RuntimeError(f"仅支持 16-bit PCM，当前 {sw * 8}-bit：{path}")
    dtype = "<i2" if sys.byteorder == "little" else ">i2"
    x = np.frombuffer(raw, dtype=dtype).astype(np.float64) / 32768.0
    if n_ch == 2:
        x = x.reshape(-1, 2).mean(axis=1)
    return x, rate


def write_wav(path, x, rate):
    x = np.clip(x, -1.0, 1.0)
    data = (x * 32767.0).astype("<i2").tobytes()
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(data)


def rms_db(x):
    r = float(np.sqrt(np.mean(x * x))) if x.size else 0.0
    return 20 * np.log10(r) if r > 1e-9 else -120.0


def spectral_subtract(x, rate, noise_seconds=0.5, alpha=1.6, beta=0.02,
                      frame_ms=23.0, hop_ms=8.0):
    frame = max(64, int(rate * frame_ms / 1000.0))
    hop = max(16, int(rate * hop_ms / 1000.0))
    n_noise = max(int(rate * noise_seconds), frame)
    if x.size < n_noise + frame:
        raise RuntimeError("录音太短，无法从开头取噪声样本——请先静音 0.5 秒再说话")

    noise = x[:n_noise]
    win = np.hanning(frame)
    spec_bins = frame // 2 + 1

    # 噪声谱：对样本分帧取幅度谱的均值（保守一点，用 90 分位而非均值，
    # 避免把噪声里的偶发峰值当成稳态底噪）
    cols = []
    for s in range(0, n_noise - frame, hop):
        cols.append(np.abs(np.fft.rfft(noise[s:s + frame] * win)))
    if not cols:
        cols = [np.abs(np.fft.rfft(noise[:frame] * win))]
    noise_mag = np.percentile(np.stack(cols), 90, axis=0)

    # 语音帧：谱减 + 谱下限，防止减去噪声时产生"音乐噪声"尖峰
    pad = frame
    xp = np.concatenate([np.zeros(frame // 2), x, np.zeros(frame)])
    out = np.zeros(xp.size + frame)
    wsum = np.zeros(xp.size + frame)
    for s in range(0, xp.size - frame, hop):
        seg = xp[s:s + frame] * win
        mag = np.abs(np.fft.rfft(seg))
        ph = np.angle(np.fft.rfft(seg))
        sub = mag - alpha * noise_mag
        sub = np.maximum(sub, beta * mag)
        frame_out = np.fft.irfft(sub * np.exp(1j * ph), n=frame) * win
        out[s:s + frame] += frame_out
        wsum[s:s + frame] += win * win
    wsum[wsum < 1e-8] = 1e-8
    y = out / wsum
    y = y[frame // 2:frame // 2 + x.size]
    return y[:x.size]


def normalize_peak(x, target=0.9):
    peak = float(np.max(np.abs(x))) if x.size else 0.0
    if peak < 1e-6:
        raise RuntimeError("降噪后信号接近全静音，说明原始录音本身没录到声音——请重录")
    return x * (target / peak)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="src", required=True)
    ap.add_argument("--out", dest="dst", required=True)
    ap.add_argument("--noise-seconds", type=float, default=0.5)
    ap.add_argument("--alpha", type=float, default=1.6, help="过减因子，越大越狠")
    ap.add_argument("--keep-level", action="store_true", help="不做峰值归一化")
    args = ap.parse_args()

    x, rate = read_wav(args.src)
    before_rms, before_peak = rms_db(x), float(np.max(np.abs(x)))
    y = spectral_subtract(x, rate, args.noise_seconds, args.alpha)
    if not args.keep_level:
        y = normalize_peak(y)
    after_rms, after_peak = rms_db(y), float(np.max(np.abs(y)))

    os.makedirs(os.path.dirname(os.path.abspath(args.dst)) or ".", exist_ok=True)
    write_wav(args.dst, y, rate)

    print(f"[denoise] {args.src} -> {args.dst}")
    print(f"[denoise] 采样率 {rate}Hz  时长 {x.size / rate:.1f}s")
    print(f"[denoise] RMS {before_rms:.1f} dB -> {after_rms:.1f} dB"
          f"   峰值 {before_peak:.3f} -> {after_peak:.3f}")
    print("[denoise] 听感检查：发闷/有金属味=过减，把 --alpha 调小（1.2）重跑；"
          "发闷+回声=麦克风太远或房间太空，那得重录，降噪救不了混响")
    return 0


if __name__ == "__main__":
    sys.exit(main())
