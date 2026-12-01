#!/bin/sh
set -eu

for workspace in packages/config packages/db apps/api apps/web; do
  printf '\nTypeScript: %s\n' "$workspace"
  (cd "$workspace" && env -i PATH="$PATH" node node_modules/typescript/bin/tsc --noEmit)
done

# Opt in only files reviewed for offline, read-only execution. Some API
# unit-test files start servers, generate fixtures or invoke system tools.
set -- \
  ./packages/config/src/index.test.ts \
  ./packages/db/src/crypto.test.ts \
  ./packages/db/src/normalization.test.ts \
  ./packages/db/src/recovery-rehearsal.test.ts \
  ./apps/api/src/admin-commands.test.ts \
  ./apps/api/src/anamnesis-validity.test.ts \
  ./apps/api/src/app.test.ts \
  ./apps/api/src/auth-config.test.ts \
  ./apps/api/src/contract-materialization.test.ts \
  ./apps/api/src/contract-propagation.test.ts \
  ./apps/api/src/email-templates.test.ts \
  ./apps/api/src/manage.test.ts \
  ./apps/api/src/pdf-mutation.test.ts \
  ./apps/api/src/request-ip.test.ts \
  ./apps/api/src/runtime-config.test.ts \
  ./apps/api/src/saas-plans.test.ts \
  ./apps/api/src/signature-evidence.test.ts \
  ./apps/api/src/storage-config.test.ts

for test_file do
  if [ ! -f "$test_file" ]; then
    printf 'Missing offline test: %s\n' "$test_file" >&2
    exit 1
  fi
done

# Reviewed and left out on purpose: they start servers, write outside the
# repository or invoke system tools. Every other Bun test file must be either
# in the list above, in this one, or named *.integration.test.ts.
excluded='./apps/api/src/docx-pdf.test.ts
./apps/api/src/external-validation.test.ts
./apps/api/src/static-files.test.ts
./apps/api/src/web-server.test.ts
./packages/db/src/integration.test.ts'

unclassified=0
for found in $(find ./packages ./apps/api -name '*.test.ts' -not -path '*/node_modules/*' -not -name '*.integration.test.ts' | sort); do
  known=0
  for test_file do
    [ "$found" = "$test_file" ] && known=1
  done
  printf '%s\n' "$excluded" | grep -qxF "$found" && known=1
  if [ "$known" -eq 0 ]; then
    printf 'Unclassified test file (add it to the offline list or to the exclusions): %s\n' "$found" >&2
    unclassified=1
  fi
done
[ "$unclassified" -eq 0 ] || exit 1

exec env -i PATH="$PATH" bun --no-env-file --no-install test "$@"
