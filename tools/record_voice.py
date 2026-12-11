#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
同频 · 真人语音样本录制器（M5′）

用途：录一段 15–25 秒的真人语音，输出 WAV，并可选转成浏览器可播放的格式。
为什么不用 ffmpeg：本机没有 ffmpeg，且 WAV/OGG 浏览器原生支持，无需转码。

用法：
  python record_voice.py --out "<路径>.wav" --seconds 20
  python record_voice.py --out "<路径>.wav" --device 1 --seconds 15 --script A
  python record_voice.py --list-devices
"""
import argparse
import json
import os
import sys
import time
import wave

SAMPLE_RATE = 44100
CHANNELS = 1

# 主题台词（来自用户真实故事）：省略号里的停顿是这句的一部分，不要抹平
VOICE_LINE = "我今天想说的不是这个……等我一下，让我把话想完。"
SCRIPTS = {
    "A": [VOICE_LINE],
    "B": [VOICE_LINE],
    "C": [VOICE_LINE],
}


def list_devices():
    try:
        import sounddevice as sd
    except ImportError:
        print("缺少 sounddevice，请先安装：pip install sounddevice", file=sys.stderr)
        return 1
    print("可用输入设备：")
    for i, d in enumerate(sd.query_devices()):
        if d["max_input_channels"] > 0:
            print(f"  [{i}] {d['name']}  采样率={d['default_samplerate']:.0f}")
    return 0


def pick_device(device: int):
    """device < 0 时列出所有输入设备让用户手选（不做自动排除——
    自动排除逻辑可能把唯一的好设备排掉，宁可让用户看一眼再选）。"""
    import sounddevice as sd
    all_devs = sd.query_devices()
    devs = [(i, d) for i, d in enumerate(all_devs) if d["max_input_channels"] > 0]
    if not devs:
        raise RuntimeError("未找到任何录音设备")
    if device >= 0:
        if device >= len(all_devs):
            raise RuntimeError(f"设备号 {device} 越界")
        return device
    print("候选录音设备（全部列出，未做任何排除）：")
    for i, d in devs:
        mark = ""
        try:
            if i == sd.default.device[0]:
                mark = "  ← 系统默认"
        except Exception:
            pass
        print(f"  [{i}] {d['name']}  采样率={d['default_samplerate']:.0f}  "
              f"通道={d['max_input_channels']}{mark}")
    while True:
        raw = input("\n输入要使用的设备号（建议选『麦克风阵列』或明确写着 Mic 的那个）：").strip()
        try:
            choice = int(raw)
        except ValueError:
            print("  请输入数字设备号")
            continue
        if choice in [i for i, _ in devs]:
            return choice
        print(f"  请从这些号码里选：{[i for i, _ in devs]}")


def record(out_path, seconds, device):
    import sounddevice as sd

    dev = pick_device(device)
    info = sd.query_devices(dev)
    print(f"[rec] 使用设备 [{dev}] {info['name']}  采样率={SAMPLE_RATE}Hz  时长={seconds}s")

    os.makedirs(os.path.dirname(os.path.abspath(out_path)) or ".", exist_ok=True)

    frames = []
    count = 0
    target = int(SAMPLE_RATE * seconds)

    def cb(indata, frame_count, time_info, status):
        nonlocal count
        if status:
            print(f"[rec] 状态: {status}", file=sys.stderr)
        frames.append(indata.copy())
        count += frame_count
        pct = min(100, int(count / target * 100))
        sys.stdout.write(f"\r[rec] 录制中 {pct:3d}%  ({count/SAMPLE_RATE:.1f}s / {seconds}s)")
        sys.stdout.flush()

    print("[rec] 嘴离麦克风 10–15cm，正常语速。")
    print("[rec] 开始后【前 0.5 秒请完全别说话】——这段静音拿来估底噪，降噪依赖它。")
    print("[rec] 允许停顿、叹气、语气词；那句里的省略号就是要留的停顿。")
    print("[rec] 3 秒后开始……")
    time.sleep(3)

    with sd.InputStream(samplerate=SAMPLE_RATE, channels=CHANNELS, dtype="int16",
                        device=dev, callback=cb):
        t0 = time.time()
        while count < target:
            time.sleep(0.05)
            if time.time() - t0 > seconds + 5:
                break
    print()

    if not frames:
        print("[rec] 错误：没有采集到任何音频数据", file=sys.stderr)
        return 2

    data = b"".join(bytes(f) for f in frames)
    with wave.open(out_path, "wb") as w:
        w.setnchannels(CHANNELS)
        w.setsampwidth(2)
        w.setframerate(SAMPLE_RATE)
        w.writeframes(data)

    actual = len(data) / (SAMPLE_RATE * CHANNELS * 2)
    size = os.path.getsize(out_path)
    print(f"[rec] 已保存: {out_path}")
    print(f"[rec] 时长 {actual:.1f}s，大小 {size/1024:.0f} KB")
    return 0


def main():
    ap = argparse.ArgumentParser(description="同频 · 真人语音样本录制器")
    ap.add_argument("--out", help="输出文件路径（.wav）")
    ap.add_argument("--seconds", type=float, default=20.0, help="录制时长（秒），建议 15–25")
    ap.add_argument("--device", type=int, default=-1, help="设备号，-1 自动选择")
    ap.add_argument("--script", choices=list(SCRIPTS.keys()), help="显示某方向的参考台词")
    ap.add_argument("--list-devices", action="store_true", help="列出录音设备后退出")
    args = ap.parse_args()

    if args.list_devices:
        return list_devices()

    if args.script:
        print("要录的这句（来自真实故事，停顿是这句的一部分）：")
        for s in SCRIPTS[args.script]:
            print(f"  「{s}」")
        print()

    if not args.out:
        print("缺少 --out", file=sys.stderr)
        return 1
    try:
        return record(args.out, args.seconds, args.device)
    except Exception as e:
        print(f"[rec] 失败: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
