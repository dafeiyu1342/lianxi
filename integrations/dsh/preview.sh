#!/usr/bin/env bash
# 空白 Web 配置和鲢汐数据库。--stock 直接复用原版宿主，其余情况仍制作独立副本。
set -euo pipefail
umask 077
stock=false
if [[ ${1:-} == --stock ]]; then
  stock=true
  shift
fi
if [[ $# -lt 2 || $# -gt 3 || ( $1 != --check && $1 != --web ) ]]; then
  printf '用法  bash integrations/dsh/preview.sh [--stock] --check|--web <面板.tgz> [DSH 安装目录]\n' >&2
  exit 2
fi
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
bundle=$(realpath "$2")
[[ -f "$bundle" && "$bundle" == *.tgz ]] || { echo '请指定面板 tgz 文件' >&2; exit 2; }
if [[ $# == 3 ]]; then
  source_dir=$3
elif cli=$(command -v dsh) && cli=$(realpath "$cli") && [[ "$cli" == */lib/bin.js ]]; then
  source_dir=${cli%/lib/bin.js}
else
  source_dir="$(npm root -g)/@deepseek-ai/dsh"
fi
source_dir=$(cd -- "$source_dir" && pwd -P)
env -i "PATH=$PATH" node "$here/prepare.mjs" --verify-host "$source_dir"
if ! type -P pnpm >/dev/null; then
  echo '预览需要 pnpm。请先安装并加入启动 DSH 的账号的 PATH，用 pnpm --version 核对。' >&2
  exit 127
fi
trial=$(mktemp -d "${TMPDIR:-/tmp}/lianxi-trial-XXXXXXXX")
trial=$(cd -- "$trial" && pwd -P)
mkdir "$trial"/{home,work,data,tmp}
printf '本次预览目录  %s\n' "$trial"
env_args=(env -i "PATH=$PATH" "HOME=$trial/home" "DSH_HOME=$trial/home/.dsh"
  "DSH_AGENTS_HOME=$trial/home/.agents" "LIANXI_DATA_ROOT=$trial/data" "TMPDIR=$trial/tmp"
  "LANG=${LANG:-C.UTF-8}" "TZ=${TZ:-Asia/Shanghai}" DSH_TELEMETRY_DISABLED=1
  npm_config_offline=true npm_config_update_notifier=false)
host=$source_dir
if [[ $stock == false ]]; then
  host="$trial/dsh"
  "${env_args[@]}" node "$here/prepare.mjs" "$source_dir" "$host"
fi
cd "$trial/work"
dsh_command=(node "$host/lib/bin.js")
"${env_args[@]}" "${dsh_command[@]}" plugin --profile web add --offline --ignore-scripts "$bundle"
# 新 HOME 未必有系统文档目录。让宿主只在本次副本中创建默认工作区。
"${env_args[@]}" node -p 'JSON.stringify([{id:"workspace-controller",config:{documentsDirectory:process.cwd()}}])' > "$trial/workspace.yml"
web=("${dsh_command[@]}" --profile web --patch "$trial/workspace.yml")
"${env_args[@]}" "${web[@]}" --dump-config |
  node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{if(!s.includes("@local/lianxi-panel")||!s.includes("documentsDirectory:"))process.exitCode=1})'
echo '已在独立配置中识别鲢汐插件。'
if [[ $1 == --web ]]; then
  exec "${env_args[@]}" "${web[@]}" --host 127.0.0.1 --port 0 --no-open
fi
