Name: @NAME@
Version: @VERSION@
Release: 1
Summary: AuroraOps endpoint client (QA build)
License: MIT
ExclusiveArch: x86_64 aarch64
Conflicts: @OTHER@
Requires: systemd >= 235
Requires(pre): shadow-utils
%global debug_package %{nil}
%global _build_id_links none
%global __strip /bin/true

%description
AuroraOps endpoint inventory and enrollment client.

%prep

%build

%install
mkdir -p "%{buildroot}"
cp -a "%{_sourcedir}/payload/." "%{buildroot}/"

%pre
getent group auroraops >/dev/null || groupadd -r auroraops || exit $?
if ! getent passwd auroraops >/dev/null; then
    useradd -r -g auroraops -d /var/lib/auroraops -M -s /usr/sbin/nologin auroraops || exit $?
fi
if [ "$(id -u auroraops)" -eq 0 ] || [ "$(id -gn auroraops)" != auroraops ]; then
    printf '%s\n' 'Existing auroraops account cannot be used as an unprivileged service user.' >&2
    exit 1
fi

%post
if [ -d /run/systemd/system ]; then
    systemctl daemon-reload || exit $?
    if [ "$1" -eq 1 ]; then
        # Stable is explicitly enabled on first installation; the performance
        # edition retains the existing distribution preset behavior.
        systemctl @SETUP_SERVICE@ auroraops-client.service || exit $?
        if systemctl is-enabled --quiet auroraops-client.service; then
            systemctl start auroraops-client.service || exit $?
        fi
    fi
fi
exit 0

%preun
if [ "$1" -eq 0 ] && [ -d /run/systemd/system ]; then
    systemctl disable --now auroraops-client.service || exit $?
fi
exit 0

%postun
if [ -d /run/systemd/system ]; then
    systemctl daemon-reload || exit $?
    if [ "$1" -ge 1 ] && systemctl is-active --quiet auroraops-client.service; then
        systemctl restart auroraops-client.service || exit $?
    fi
fi
exit 0

%files
%dir /usr/libexec/auroraops
/usr/libexec/auroraops/client
/usr/libexec/auroraops/service
/usr/lib/systemd/system/auroraops-client.service
/usr/share/applications/auroraops-client.desktop
/usr/share/icons/hicolor/scalable/apps/auroraops-client.svg
