#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
同频 · 录音稿裁剪器

从「为什么做」的原文里裁出一句能录 15–25 秒的话。

为什么需要：带情绪的叙述语速只有 ~3.2–3.6 字/秒（不是 4–5），
所以 15–25 秒对应约 50–80 字（含标点）。原文通常 300+ 字，直接录会超时 3 倍以上。

用法：
  python cut_script.py                 # 列出内置候选稿 + 时长
  python cut_script.py --check "<文本>"  # 校验任意一句的时长
  python cut_script.py --tempo "<文本>" # 输出慢/常/快三种语速下的秒数
"""
import argparse
import re
import sys

# 情绪化叙述的语速（字/秒，含标点）
TEMPO_SLOW = 3.0     # 很慢、很多停顿
TEMPO_NORMAL = 3.4  # 正常叙述
TEMPO_FAST = 4.0     # 稍快、克制
MIN_SEC, MAX_SEC = 15.0, 25.0


def count_units(text):
    """字数 = 汉字 + 标点（标点也要念，占时间）"""
    han = len(re.findall(r'[\u4e00-\u9fff]', text))
    pun = len(re.findall(r'[，。；：、？！""''…—]', text))
    return han, pun, han + pun


def estimate(text):
    han, pun, total = count_units(text)
    return {
        "han": han, "punct": pun, "total": total,
        "slow": total / TEMPO_SLOW,
        "normal": total / TEMPO_NORMAL,
        "fast": total / TEMPO_FAST,
    }


def verdict(e):
    n = e["normal"]
    if MIN_SEC <= n <= MAX_SEC:
        return "✓ 合适"
    if n < MIN_SEC:
        return f"偏短（差 {MIN_SEC - n:.0f} 秒，可加一句或放慢）"
    return f"偏长（超 {n - MAX_SEC:.0f} 秒，需删）"


# 内置候选稿 —— 全部取自用户真实故事（车站 / 记得按时吃饭 / 草草收尾 / 等下次见面）
CANDIDATES = [
    ("车站·两句版（推荐）",
     "我到了车站才想明白，那天该说的不是记得按时吃饭。"
     "我其实想问的是，你有没有留一点钱给自己。"
     "我张了张嘴，最后还是咽了回去。"),
    ("草草收尾版（情绪最强）",
     "我怕的不是说不出口，我怕的是草草收尾。"
     "因为草草收尾至少还是平的，是好好的。"
     "真的开口说了，剩下的时间就变了味道。"),
    ("等下次见面（点题机制）",
     "我妈每次打电话都问吃了吗，我说吃了，然后就没了。"
     "有句话我们说了很多次，就是等下次见面说了。"
     "可其实每次都没有下次。"),
    ("四句完整版（最接近原文）",
     "我到了车站才想明白，那天该说的不是记得按时吃饭。"
     "我怕的不是说不出口，我怕的是草草收尾。"
     "我张了张嘴，最后还是咽了回去。"),
]


def main():
    ap = argparse.ArgumentParser(description="同频 · 录音稿裁剪器")
    ap.add_argument("--check", help="校验一句文本的时长")
    ap.add_argument("--tempo", help="输出三种语速的秒数")
    args = ap.parse_args()

    if args.check or args.tempo:
        text = args.check or args.tempo
        e = estimate(text)
        print(f"字数: {e['total']}  (汉字 {e['han']} + 标点 {e['punct']})")
        print(f"很慢/停顿多 : {e['slow']:.1f} 秒")
        print(f"正常叙述     : {e['normal']:.1f} 秒")
        print(f"稍快/克制    : {e['fast']:.1f} 秒")
        print(f"结论: {verdict(e)}  (目标 {MIN_SEC:.0f}–{MAX_SEC:.0f} 秒)")
        return 0 if MIN_SEC <= e["normal"] <= MAX_SEC else 1

    print("=" * 62)
    print("  录音稿候选（全部取自你的真实故事）")
    print("=" * 62)
    for tag, text in CANDIDATES:
        e = estimate(text)
        print(f"\n【{tag}】{e['total']}字")
        print(f"  时长 {e['slow']:.0f}–{e['fast']:.0f} 秒   {verdict(e)}")
        print(f"  「{text}」")
    print("\n提示：念的时候允许停顿和叹气 —— 那是加分项，不是减分项。")
    print("      念完录完跑 verify_voice.py 确认质量。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
