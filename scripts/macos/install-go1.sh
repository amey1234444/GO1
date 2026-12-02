#!/bin/bash
# Explicit unattended installation. Never bypass Gatekeeper, TCC or elevation.
set -Eeuo pipefail
trap 'echo "GO1 install: command failed at line $LINENO (exit $?)." >&2' ERR
source_app="$(cd "$(dirname "$0")" && pwd)/GO1.app"
target_dir="$HOME/Applications"
config_dir="$HOME/Library/Application Support/GO1"
replace=0; quiet=0; configured=0; managed_website=""
screenshots=true; cloudAI=true; liveGuidance=true; captureShortcut=false
usage(){ echo 'Usage: bash install-go1.sh [--source GO1.app] [--target DIRECTORY] [--config-dir DIRECTORY] [--replace] [--quiet] [--disable screenshots,cloudAI,liveGuidance,captureShortcut] [--enable NAME,...] [--managed-website https://your-site (connection code from stdin)]'; }
die(){ echo "GO1 install: $*" >&2; exit 1; }
while (($#)); do
  case "$1" in
    --source|--target|--config-dir|--managed-website) (($#>=2)) || die "Missing value for $1"; case "$1" in --source) source_app="$2";; --target) target_dir="$2";; --config-dir) config_dir="$2";; --managed-website) managed_website="$2";; esac; shift 2;;
    --replace) replace=1; shift;;
    --quiet) quiet=1; shift;;
    --enable|--disable) (($#>=2)) || die "Missing feature list"; value=true; [[ "$1" == --disable ]] && value=false; IFS=, read -r -a names <<< "$2"; ((${#names[@]})) || die 'Empty feature list';
      for name in "${names[@]}"; do case "$name" in screenshots|cloudAI|liveGuidance|captureShortcut) printf -v "$name" '%s' "$value";; *) die "Unknown feature: $name";; esac; done; configured=1; shift 2;;
    --help) usage; exit 0;;
    *) usage >&2; die "Unknown option: $1";;
  esac
done
[[ "$(uname -s)" == Darwin ]] || die 'This installer requires macOS.'
[[ "$(uname -m)" == arm64 ]] || die 'This package requires Apple Silicon.'
# Managed installation is an explicitly invoked, online authorization check.
# It never removes Gatekeeper/quarantine or asks for elevated privileges.
if [[ -n "$managed_website" ]]; then
  [[ "$managed_website" =~ ^https://[a-zA-Z0-9][a-zA-Z0-9.-]*(:[0-9]{1,5})?$ ]] || die 'Managed website must be an HTTPS origin without a path.'
  IFS= read -r connection_code || die 'Supply a single-use website connection code on stdin.'
  [[ "$connection_code" =~ ^[a-f0-9]{48}$ ]] || die 'Invalid connection code.'
  connection_result=$(printf 'url = "%s/api/accounts/device-redeem"\nheader = "Origin: %s"\nheader = "Content-Type: application/json"\ndata = "{\\"code\\":\\"%s\\"}"\n' "$managed_website" "$managed_website" "$connection_code" | /usr/bin/curl --config - --proto '=https' --fail --silent --show-error --max-time 15 --max-filesize 16384) || die 'Website connection failed.'
  unset connection_code
  connection_token=$(printf '%s' "$connection_result" | /usr/bin/plutil -extract token raw -o - -) || die 'Invalid connection response.'
  [[ "$connection_token" =~ ^u_[a-f0-9]{64}$ ]] || die 'Invalid connection token.'
  policy_result=$(printf 'url = "%s/api/accounts/policy"\nheader = "Authorization: Bearer %s"\n' "$managed_website" "$connection_token" | /usr/bin/curl --config - --proto '=https' --fail --silent --show-error --max-time 15 --max-filesize 16384) || die 'Could not load installer policy.'
  unset connection_token connection_result
  allowed=$(printf '%s' "$policy_result" | /usr/bin/plutil -extract policy.allowUnattendedInstallation raw -o - -) || die 'No managed installation permission.'
  [[ "$allowed" == true ]] || die 'Administrator has disabled managed unattended installation.'
  for name in screenshots cloudAI liveGuidance captureShortcut; do
    allowed=$(printf '%s' "$policy_result" | /usr/bin/plutil -extract "policy.features.$name" raw -o - -) || die 'Invalid managed feature policy.'
    [[ "$allowed" == true || "$allowed" == false ]] || die 'Invalid managed feature value.'
    [[ "$allowed" == true ]] || printf -v "$name" '%s' false
  done
  configured=1
fi
[[ -d "$source_app" && ! -L "$source_app" ]] || die 'GO1.app was not found beside this script. Mount the DMG or supply --source.'
[[ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$source_app/Contents/Info.plist")" == dev.go1.transcription ]] || die 'Unexpected bundle identifier.'
/usr/bin/codesign --verify --deep --strict "$source_app" || die 'Application signature integrity failed.'
if /usr/bin/pgrep -x GO1 >/dev/null; then die 'Quit GO1 before installing or upgrading.'; fi
mkdir -p "$target_dir" || die 'Target is not writable. Use your Applications folder or an administrator-managed deployment.'
target_dir="$(cd "$target_dir" && pwd)"
destination="$target_dir/GO1.app"
[[ ! -L "$destination" ]] || die 'Refusing to replace an application symlink.'
[[ ! -e "$destination" || "$replace" == 1 ]] || die 'GO1 is already installed. Use --replace to upgrade.'
[[ "$(cd "$source_app" && pwd)" != "$destination" ]] || die 'Source and destination must differ.'
if [[ "$configured" == 1 && ( -e "$config_dir/settings.json" || -e "$config_dir/feature-defaults.json" ) ]]; then die 'Feature settings already exist. Change them in GO1 Settings; existing preferences are preserved.'; fi
if [[ -e "$destination" ]]; then
  [[ -d "$destination" && "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$destination/Contents/Info.plist")" == dev.go1.transcription ]] || die 'Existing destination is not GO1.'
fi
staging="$(mktemp -d "$target_dir/.go1-install.XXXXXX")"
backup="$staging/previous.app"
installed=0; defaults_written=0
cleanup(){
  result=$?
  if [[ $result != 0 ]]; then
    if [[ "$defaults_written" == 1 ]]; then rm -f "$config_dir/feature-defaults.json"; fi
    if [[ "$installed" == 1 ]]; then rm -rf "$destination"; fi
    if [[ -d "$backup" ]]; then
      if ! mv "$backup" "$destination"; then echo "GO1 install: restore the previous app from $backup" >&2; exit "$result"; fi
    fi
  fi
  rm -rf "$staging"; exit "$result"
}
trap cleanup EXIT
/usr/bin/ditto "$source_app" "$staging/GO1.app"
/usr/bin/codesign --verify --deep --strict "$staging/GO1.app"
# Preserve quarantine provenance when installing from a downloaded image.
quarantine=$(/usr/bin/xattr -p com.apple.quarantine "$source_app" 2>/dev/null || /usr/bin/xattr -p com.apple.quarantine "$(dirname "$source_app")" 2>/dev/null || true)
if [[ -n "$quarantine" ]]; then /usr/bin/xattr -w com.apple.quarantine "$quarantine" "$staging/GO1.app"; fi
if [[ "$configured" == 1 ]]; then
  mkdir -p "$config_dir"; umask 077
  printf '{"screenshots":%s,"cloudAI":%s,"liveGuidance":%s,"captureShortcut":%s}\n' "$screenshots" "$cloudAI" "$liveGuidance" "$captureShortcut" > "$staging/feature-defaults.json"
  # -lint reads property lists, not raw JSON, on supported macOS releases.
  # Convert a validation copy; keep the app configuration in JSON.
  /usr/bin/plutil -convert xml1 -o "$staging/feature-defaults.plist" "$staging/feature-defaults.json"
  /usr/bin/plutil -lint "$staging/feature-defaults.plist"
fi
if [[ -e "$destination" ]]; then mv "$destination" "$backup"; fi
mv "$staging/GO1.app" "$destination"
installed=1
if [[ "$configured" == 1 ]]; then defaults_written=1; cp "$staging/feature-defaults.json" "$config_dir/feature-defaults.json"; chmod 600 "$config_dir/feature-defaults.json"; fi
[[ "$quiet" == 1 ]] || echo "Installed $destination. Launch it when ready. Recording permissions must be granted by the user."
