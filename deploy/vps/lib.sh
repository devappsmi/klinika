# shellcheck shell=bash
# Shared by the scripts in this folder: reads .env WITHOUT running it as shell code, so a value
# may hold < > & ; $ or spaces (an e-mail sender "UCMS <no-reply@…>", an SMTP password).
# Follows Docker Compose for the usual forms: KEY=value, KEY="value", KEY='value', blank
# lines, # comments, and an unquoted value ending at " #" (an inline comment).
load_env() {
  local file=${1:-.env} line key value
  [[ -f $file ]] || { echo "No $file — run: bash init.sh" >&2; exit 1; }
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    [[ $line =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
    key=${BASH_REMATCH[1]}
    value=${BASH_REMATCH[2]}
    if [[ $value =~ ^\"(.*)\"[[:space:]]*(#.*)?$ ]] || [[ $value =~ ^\'(.*)\'[[:space:]]*(#.*)?$ ]]; then
      value=${BASH_REMATCH[1]}
    else
      value=${value%%[[:space:]]#*}
      value=${value%"${value##*[![:space:]]}"}
    fi
    export "$key=$value"
  done < "$file"
}
