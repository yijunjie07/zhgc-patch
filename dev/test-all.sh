#!/usr/bin/env bash
# 跑全部测试（提交前跑一次）：语法检查 + dev/core/ 和每个功能目录（dev/<功能>/）里的 test-*。
# 用法：./dev/test-all.sh
set -u
cd "$(dirname "$0")/.."
fail=0

echo "== 语法"
for f in patch/core/about.js patch/features/*/*.js; do
  case "$f" in
    */app_week.js) continue ;;  # 标题事件代码是插进压缩代码中间的片段，不是完整的脚本，由它自己的测试管
  esac
  node --check "$f" || { echo "✗ $f"; fail=1; }
done
python3 -m py_compile patch/apply.py patch/release_info.py server/server.py server/zdelta.py || fail=1
for f in build.sh dev/*.sh; do bash -n "$f" || { echo "✗ $f"; fail=1; }; done
for f in server/page.html server/admin.html; do
  python3 -c "
import sys
s = open(sys.argv[1], encoding='utf-8').read()
open('/tmp/zhgc-page-check.js', 'w').write(s[s.index('<script>') + 8:s.index('</script>')])" "$f" && node --check /tmp/zhgc-page-check.js || { echo "✗ $f"; fail=1; }
done
rm -f /tmp/zhgc-page-check.js
[ $fail -eq 0 ] && echo "✓ 都没问题"

# dev/core/ 和每个功能目录 dev/<功能>/ 里的 test-*（以后加功能，测试放进 dev/<功能>/ 就会自动跑）
for t in dev/*/test-*; do
  [ -f "$t" ] || continue
  case "$t" in
    *.mjs) cmd=(node "$t") ;;
    *.py) cmd=(python3 "$t") ;;
    *) continue ;;
  esac
  out="$("${cmd[@]}" 2>&1)"; rc=$?
  printf '== %-34s %s\n' "$t" "$(printf '%s\n' "$out" | tail -1)"
  if [ $rc -ne 0 ]; then
    fail=1
    printf '%s\n' "$out" | grep -E '^✗|Error|错误' | head -20
  fi
done

[ $fail -eq 0 ] && echo "全部通过" || { echo "有失败的"; exit 1; }
