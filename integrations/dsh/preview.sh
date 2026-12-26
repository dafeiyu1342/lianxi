#!/usr/bin/env bash
# 创建单独的 DSH、空白 Web 配置和鲢汐数据库。只在显式指定 --web 时启动本地服务。
set -euo pipefail
umask 077
if [[ $# -lt 2 || $# -gt 3 || ( $1 != --check && $1 != --web ) ]]; then
  printf '用法  bash integrations/dsh/preview.sh --check|--web <面板.tgz> [DSH 安装目录]\n' >&2
  exit 2
fi
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
bundle=$(realpath "$2")
[[ -f "$bundle" && "$bundle" == *.tgz ]] || { echo '请指定面板 tgz 文件' >&2; exit 2; }
source_dir=${3:-"$(npm root -g)/@deepseek-ai/dsh"}
trial=$(mktemp -d "${TMPDIR:-/tmp}/lianxi-trial-XXXXXXXX")
trial=$(cd -- "$trial" && pwd -P)
mkdir "$trial"/{home,work,data,tmp}
printf '本次预览目录  %s\n' "$trial"
env_args=(env -i "PATH=$PATH" "HOME=$trial/home" "DSH_HOME=$trial/home/.dsh"
  "DSH_AGENTS_HOME=$trial/home/.agents" "LIANXI_DATA_ROOT=$trial/data" "TMPDIR=$trial/tmp"
  "LANG=${LANG:-C.UTF-8}" "TZ=${TZ:-Asia/Shanghai}" DSH_TELEMETRY_DISABLED=1
  npm_config_offline=true npm_config_update_notifier=false)
"${env_args[@]}" node "$here/prepare.mjs" "$source_dir" "$trial/dsh"
cd "$trial/work"
dsh_command=(node "$trial/dsh/lib/bin.js")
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
