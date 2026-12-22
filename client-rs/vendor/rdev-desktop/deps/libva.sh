#!/usr/bin/env bash

set -ex

cd libva

make distclean >/dev/null 2>&1 || make clean >/dev/null 2>&1 || true
git clean -fdX >/dev/null 2>&1 || true
rm -f ltmain.sh configure m4/libtool.m4 m4/ltoptions.m4 m4/ltsugar.m4 m4/ltversion.m4 m4/lt~obsolete.m4
git checkout -- pkgconfig/libva.pc.in pkgconfig/libva-x11.pc.in pkgconfig/libva-drm.pc.in >/dev/null 2>&1 || true

export CFLAGS="${CFLAGS:-} -fPIC"
export CXXFLAGS="${CXXFLAGS:-} -fPIC"

if [ "${TARGET_ARCH:-}" == "aarch64" ]; then
    export PKG_CONFIG_PATH="/usr/lib/aarch64-linux-gnu/pkgconfig:/usr/lib64/pkgconfig:/usr/share/pkgconfig:/usr/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
    VA_DRIVERS_PATH="/usr/lib/aarch64-linux-gnu/dri:/usr/lib64/dri:/usr/lib/dri"
else
    export PKG_CONFIG_PATH="/usr/lib/x86_64-linux-gnu/pkgconfig:/usr/lib64/pkgconfig:/usr/share/pkgconfig:/usr/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
    VA_DRIVERS_PATH="/usr/lib/x86_64-linux-gnu/dri:/usr/lib64/dri:/usr/lib/dri"
fi

# required to make ffmpeg's configure work (idempotent when git is unavailable)
grep -q -- "-lva -ldrm -ldl" pkgconfig/libva.pc.in || sed -i -e "s/-lva$/-lva -ldrm -ldl/" pkgconfig/libva.pc.in
grep -q -- "-lX11 -lXext -lXfixes -ldrm" pkgconfig/libva-x11.pc.in || sed -i -e 's/-lva-\${display}$/-lva-\${display} -lX11 -lXext -lXfixes -ldrm/' pkgconfig/libva-x11.pc.in
grep -q -- '-lva-\${display} -ldrm' pkgconfig/libva-drm.pc.in || sed -i -e 's/-lva-\${display}$/-lva-\${display} -ldrm/' pkgconfig/libva-drm.pc.in

./autogen.sh --prefix=$(readlink -f "$DIST") \
    --enable-static=yes \
    --enable-shared=yes \
    --enable-drm \
    --enable-x11 \
    --disable-glx \
    --with-drivers-path="$VA_DRIVERS_PATH" \
    ${LIBVA_EXTRA_ARGS:-}

make -j$NPROCS
make install
