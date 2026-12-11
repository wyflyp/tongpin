#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
同频 · 真人语音样本校验器（M5′ 验收）

检查项：
  1. 文件存在、可解码、时长在 15–25 秒区间（可放宽）
  2. 音量：峰值与 RMS —— 排除静音/爆音/过轻
  3. 有效语音比例：非静音采样点占比 —— 区分"录到了"和"录到了东西"
  4. 直流偏移：检测设备底噪偏移
输出 JSON，便于自动化任务解析。

用法：
  python verify_voice.py "<路径>.wav"
  python verify_voice.py "<路径>" --json
"""
import argparse
import json
import os
import struct
import sys
import wave

MIN_SEC = 8.0
MAX_SEC = 40.0
IDEAL_MIN, IDEAL_MAX = 15.0, 25.0


def analyze(path):
    result = {
        "path": path,
        "exists": os.path.isfile(path),
        "ok": False,
        "checks": [],
        "warnings": [],
        "errors": [],
    }
    if not result["exists"]:
        result["errors"].append("文件不存在")
        return result

    size = os.path.getsize(path)
    result["size_bytes"] = size
    if size < 1000:
        result["errors"].append(f"文件过小（{size} 字节），可能是空文件")
        return result

    try:
        with wave.open(path, "rb") as w:
            nch = w.getnchannels()
            sw = w.getsampwidth()
            sr = w.getframerate()
            nf = w.getnframes()
            raw = w.readframes(nf)
    except wave.Error as e:
        result["errors"].append(f"无法解析为 WAV：{e}")
        return result

    duration = nf / float(sr) if sr else 0.0
    result.update({
        "channels": nch,
        "sample_width_bytes": sw,
        "sample_rate": sr,
        "frames": nf,
        "duration_sec": round(duration, 2),
    })

    if sw != 2:
        result["warnings"].append(f"采样宽度 {sw*8}bit（非 16bit），音量分析按近似处理")
        return result

    samples = struct.unpack(f"<{len(raw)//2}h", raw[:len(raw)//2*2])
    if not samples:
        result["errors"].append("没有采样点")
        return result

    peak = max(abs(s) for s in samples)
    rms = (sum(s*s for s in samples) / len(samples)) ** 0.5
    mean = sum(samples) / len(samples)

    peak_db = 20 * __import__("math").log10(peak / 32768.0) if peak > 0 else -99.0
    rms_db = 20 * __import__("math").log10(rms / 32768.0) if rms > 0 else -99.0

    # 有效语音比例：绝对值超过 -45dBFS(≈580) 的采样点占比
    thresh = 580
    active = sum(1 for s in samples if abs(s) > thresh)
    active_ratio = active / float(len(samples))

    result.update({
        "peak": peak,
        "peak_dbfs": round(peak_db, 1),
        "rms": int(rms),
        "rms_dbfs": round(rms_db, 1),
        "dc_offset": round(mean, 1),
        "active_ratio": round(active_ratio, 4),
    })

    # ---- 判定 ----
    def check(name, ok, detail):
        result["checks"].append({"name": name, "pass": bool(ok), "detail": detail})

    if not (MIN_SEC <= duration <= MAX_SEC):
        result["errors"].append(f"时长 {duration:.1f}s 不在 {MIN_SEC}–{MAX_SEC}s 可接受区间")
    check("时长可接受", MIN_SEC <= duration <= MAX_SEC, f"{duration:.1f}s")

    if not (IDEAL_MIN <= duration <= IDEAL_MAX):
        result["warnings"].append(
            f"时长 {duration:.1f}s 偏离建议区间 {IDEAL_MIN}–{IDEAL_MAX}s（评审不听超过 60s）")
    check("时长在建议区间", IDEAL_MIN <= duration <= IDEAL_MAX, f"{duration:.1f}s")

    if peak == 0:
        result["errors"].append("全静音（峰值为 0）")
    check("非全静音", peak > 0, f"峰值 {peak_db:.1f} dBFS")

    if peak_db > -0.5:
        result["warnings"].append(f"峰值 {peak_db:.1f} dBFS 接近削波，可能失真")
    check("无削波", peak_db <= -0.5, f"{peak_db:.1f} dBFS")

    if rms_db < -45:
        result["errors"].append(f"整体音量过低 {rms_db:.1f} dBFS，可能没录到人声")
    check("音量足够", rms_db >= -45, f"{rms_db:.1f} dBFS")

    if active_ratio < 0.05:
        result["errors"].append(f"有效语音占比仅 {active_ratio*100:.1f}%，几乎没有内容")
    check("有效语音占比", active_ratio >= 0.05, f"{active_ratio*100:.1f}%")

    if abs(mean) > 500:
        result["warnings"].append(f"直流偏移 {mean:.0f}，可能有设备底噪")
    check("无明显直流偏移", abs(mean) <= 500, f"{mean:.1f}")

    result["ok"] = not result["errors"]
    return result


def main():
    ap = argparse.ArgumentParser(description="同频 · 真人语音样本校验器")
    ap.add_argument("path", help="音频文件路径")
    ap.add_argument("--json", action="store_true", help="仅输出 JSON")
    args = ap.parse_args()

    res = analyze(args.path)
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0 if res["ok"] else 1

    print(f"文件: {res['path']}")
    if not res["exists"]:
        print("  ✗ 文件不存在")
        return 1
    print(f"大小: {res.get('size_bytes', 0)/1024:.0f} KB   时长: {res.get('duration_sec', 0):.1f}s   "
          f"采样率: {res.get('sample_rate', 0)}Hz   通道: {res.get('channels', 0)}")
    print(f"峰值: {res.get('peak_dbfs', 0):.1f} dBFS   RMS: {res.get('rms_dbfs', 0):.1f} dBFS   "
          f"有效语音: {res.get('active_ratio', 0)*100:.1f}%")
    print()
    for c in res["checks"]:
        print(f"  {'✓' if c['pass'] else '✗'} {c['name']}: {c['detail']}")
    for w in res["warnings"]:
        print(f"  ! 提醒: {w}")
    for e in res["errors"]:
        print(f"  ✗ 错误: {e}")
    print()
    print("结论:", "通过 ✓ 可接入演示" if res["ok"] else "未通过 ✗ 需重录")
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
