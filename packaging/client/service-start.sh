#!/bin/sh
set -eu
marker=/var/lib/auroraops/edition
# Stored outside package payload; a different core must not consume another
# core's state (the two currently use different password hash formats).
if [ -e "$marker" ]; then
    if [ "$(cat "$marker")" != "@EDITION@" ]; then
        printf '%s\n' 'AuroraOps state belongs to a different edition. Stop and follow the documented migration procedure.' >&2
        exit 2
    fi
else
    if [ -e /var/lib/auroraops/state/machine-state.json ]; then
        printf '%s\n' 'AuroraOps found unlabelled machine state. Verify its edition before import.' >&2
        exit 2
    fi
    (set -C; umask 077; printf '%s\n' '@EDITION@' > "$marker")
fi
exec /usr/libexec/auroraops/client service --state-dir /var/lib/auroraops/state --ipc-addr /run/auroraops/service.sock
