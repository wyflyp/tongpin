#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
同频 · 一键录制备忘（M5′）

用法：
  python prep_voice.py          # 交互：显示台词 → 录 20s → 降噪 → 校验 → 试听 → 同步到 dist/assets/
  python prep_voice.py --seconds 18
  python prep_voice.py --from <已有音频路径>   # 手机录的 m4a/mp3 走这条路（降噪+同步，不重录）
  python prep_voice.py --no-denoise            # 跳过降噪（想对比降噪前后时用）

流程：录制 → 降噪 → 校验 → 试听确认 → 通过才复制到 dist/assets/voice-sample.wav → demo 自动生效。
"""
import argparse
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.join(ROOT, "tools")
PY = sys.executable
ASSETS = os.path.join(ROOT, "assets")
DIST_ASSETS = os.path.join(ROOT, "dist", "assets")
TARGET = os.path.join(DIST_ASSETS, "voice-sample.wav")

# 主题台词：来自用户真实故事里那句"舍不得把草稿收尾"。
# 它既是说给故事里那个人的，也是说给这个作品的——必须两个人同时在场才说得完。
#
# 【2026-11-29 20:30 更新】换用用户口述的真实故事原句，替换掉原先过短的版本：
#   原句「我今天想说的不是这个……等我一下，让我把话想完。」实测仅 24 字 ≈ 7 秒，
#   低于 15–25 秒目标区间，导出的语音会明显偏短、显得像提示音而非人的声音。
# 现句 59 字 ≈ 17–20 秒，与帖子「为什么做」定稿、demo 的 B 侧示例文字同调（R30）。
# 换稿请用 tools/cut_script.py --check "<句子>" 复核时长。
VOICE_LINE = (
    "我到了车站才想明白，那天该说的不是记得按时吃饭。"
    "我其实想问的是，你有没有留一点钱给自己。"
    "我张了张嘴，最后还是咽了回去。"
)


def banner():
    print("=" * 56)
    print("  同频 · 录一段 15–25 秒的真人语音")
    print("=" * 56)
    print("\n要录的就是这一句：\n")
    print(f"  「{VOICE_LINE}」")
    print("\n  三句话中间那两口气是这句的一部分，别抹平——"
          "「我张了张嘴，最后还是咽了回去」前面停一下，那就是作品本身。")
    print("  念的时候像在回忆，不像在背稿。")
    print("\n姿势（比环境重要）：")
    print("  · 嘴离麦克风 10–15cm，用笔记本内置麦就够")
    print("  · 正常语速，按「你平时跟妈说话」的语速，不是念稿的语速")
    print("  · 按下开始后【前 0.5 秒请完全别说话】——这段拿来估底噪，降噪靠它")
    print("\n为什么这样安排：评委听的是内容，不是环境底噪。")
    print("      近距离 + 后期降噪，比找一个安静房间更容易做到，效果更好。")
    print("      但混响救不了：听起来发闷/有回声 = 麦克风太远或房间太空，得重录。\n")


def sync(src):
    os.makedirs(DIST_ASSETS, exist_ok=True)
    shutil.copyfile(src, TARGET)
    size = os.path.getsize(TARGET) / 1024
    print(f"[sync] 已同步 -> {TARGET}  ({size:.0f} KB)")
    print("[sync] demo 打开时会自动播放这段真人录音（无需改代码）")
    return TARGET


def denoise(src, dst):
    print("\n[denoise] 谱减降噪中（取开头 0.5s 作噪声样本 + 峰值归一化）…")
    r = subprocess.run([PY, os.path.join(TOOLS, "denoise_voice.py"),
                        "--in", src, "--out", dst])
    return r.returncode == 0


def open_for_listen(path):
    """Windows 用默认播放器直接打开，让用户马上试听。"""
    try:
        os.startfile(path)  # noqa: ATT004 - Windows only
        print(f"[play] 已用系统默认播放器打开: {path}")
    except Exception as e:
        print(f"[play] 自动打开失败（{e}），请手动双击试听：")
        print(f"       {path}")


def listen_loop(path):
    """试听确认循环：返回 'y' / 'r' / 'q'。"""
    while True:
        ans = input("     [空格+回车]=打开试听  y=内容没问题，采用  r=重录  q=放弃：").strip().lower()
        if ans == "":
            open_for_listen(path)
            continue
        if ans in ("y", "r", "q"):
            return ans


def parse_args():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seconds", type=float, default=20.0)
    ap.add_argument("--device", type=int, default=-1, help="设备号；缺省=列出全部候选让你选")
    ap.add_argument("--from", dest="src", help="使用已有音频文件（手机录的 m4a/mp3）")
    ap.add_argument("--no-denoise", action="store_true", help="跳过降噪，直接用原始录音")
    ap.add_argument("--auto", action="store_true",
                    help="非交互模式：录一次→降噪→校验→通过即同步，不等待人工输入（供定时任务用）")
    return ap.parse_args()


def run_interactive(args):
    """交互模式：录 → 降噪 → 校验 → 试听确认 → 同步（需要人工在场）"""
    os.makedirs(ASSETS, exist_ok=True)
    os.makedirs(DIST_ASSETS, exist_ok=True)

    if args.src:
        src = os.path.abspath(args.src)
        if not os.path.isfile(src):
            print(f"[x] 文件不存在: {src}", file=sys.stderr)
            return 1
        print(f"[in] 使用已有文件: {src}")
        if not src.lower().endswith(".wav"):
            print("[!] 提示：浏览器仅可靠支持 WAV。若是 m4a/mp3，请在 Qoder 里引用或用 ffmpeg 转码。")
        open_for_listen(src)
        sync(src)
        return 0

    banner()
    raw = os.path.join(ASSETS, "voice-sample-raw.wav")
    clean = os.path.join(ASSETS, "voice-sample-clean.wav")

    while True:
        print(f"[rec] 开始录制（约 {args.seconds:.0f} 秒；设备若未指定会先列出候选让你选）…\n")
        r = subprocess.run([PY, os.path.join(TOOLS, "record_voice.py"),
                            "--out", raw, "--seconds", str(args.seconds),
                            "--device", str(args.device)])
        if r.returncode != 0:
            print("\n[x] 录制失败。")
            ans = input("    回车重录一次，输入 q 退出：").strip().lower()
            if ans == "q":
                return r.returncode
            continue

        # 先降噪再校验：校验要判的是最终要上线的那段声音
        if args.no_denoise:
            final_src, tag = raw, "原始（未降噪）"
        else:
            if not denoise(raw, clean):
                print("\n[x] 降噪失败（多半是开头那 0.5 秒没留静音，或整段太短）。")
                ans = input("    回车重录一次（记得开头先别说话），输入 q 退出：").strip().lower()
                if ans == "q":
                    return 1
                continue
            final_src, tag = clean, "降噪后"

        print()
        v = subprocess.run([PY, os.path.join(TOOLS, "verify_voice.py"), final_src])
        if v.returncode != 0:
            print("\n[x] 校验未通过（很可能是静音或声音太小）—— 不要将就，重录。")
            print("    建议：离麦克风再近一点 / 确认选对了输入设备 / 开头留 0.5 秒静音。")
            ans = input("    回车重录一次，输入 q 退出：").strip().lower()
            if ans == "q":
                return v.returncode
            continue

        # 校验通过 ≠ 内容对，也 ≠ 听感好。必须试听确认。
        print(f"\n[ok] 音量/时长/语音占比校验通过（{tag}）。但**通过不代表内容对**，请试听：")
        print(f"     试听文件：{final_src}")
        print(f"     （想对比原始版：{raw}）")
        ans = listen_loop(final_src)
        if ans == "r":
            continue
        if ans == "q":
            print("[exit] 未采用本次录音。")
            return 0
        if ans == "y":
            out = os.path.join(ASSETS, "voice-sample.wav")
            shutil.copyfile(final_src, out)
            sync(out)
            print("\n[done] 全部完成：录音已降噪、校验、试听确认并接入演示模式。")
            print("[next] 告诉 Qoder：voice-sample.wav 已在 dist/assets/，demo 已自动接入。")
            return 0
    return 0


# ---- 非交互模式（供定时任务/无人值守使用）----
def run_auto(seconds, device):
    """无人值守：录一次 → 降噪 → 校验 → 通过则同步。
    不做 input() 交互，避免在定时任务里阻塞等待。"""
    os.makedirs(ASSETS, exist_ok=True)
    os.makedirs(DIST_ASSETS, exist_ok=True)
    raw = os.path.join(ASSETS, "voice-sample-raw.wav")
    clean = os.path.join(ASSETS, "voice-sample-clean.wav")

    print(f"[rec] 录制 {seconds:.0f}s…")
    r = subprocess.run([PY, os.path.join(TOOLS, "record_voice.py"),
                        "--out", raw, "--seconds", str(seconds),
                        "--device", str(device)])
    if r.returncode != 0:
        print("[x] 录制失败", file=sys.stderr)
        return r.returncode

    if denoise(raw, clean):
        final_src = clean
    else:
        print("[!] 降噪失败，改用原始录音")
        final_src = raw

    print()
    v = subprocess.run([PY, os.path.join(TOOLS, "verify_voice.py"), final_src])
    if v.returncode != 0:
        print("[x] 校验未通过 —— 需人工重录")
        return v.returncode

    out = os.path.join(ASSETS, "voice-sample.wav")
    shutil.copyfile(final_src, out)
    sync(out)
    print("[done] 录音已校验并接入演示模式。")
    return 0


if __name__ == "__main__":
    _args = parse_args()
    if _args.auto:
        sys.exit(run_auto(_args.seconds, _args.device))
    sys.exit(main())
