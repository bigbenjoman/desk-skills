#!/usr/bin/env bash
# Builds bash 3.2.57, the /bin/bash every Mac ships, into <prefix>/bin/bash on a Linux CI runner, for
# tests.yml's bash 3.2 shards (.github/actions/bash32 caches it). The recipe is the official bash:3.2
# image's (tianon/docker-bash): GNU's tarball, verified against Chet Ramey's signing key, and compiler
# flags that keep 2006 C building under a current gcc. Needs curl, gpg, gcc and make.
#   tests/ci_bash32.sh "$HOME/.cache/desk-bash32"
set -eu
prefix=${1:?usage: ci_bash32.sh <prefix>}
VERSION=3.2.57
KEY=7C0135FB088AAF6C66C650B9BB5869F064EA74AB
work=$(mktemp -d "${TMPDIR:-/tmp}/bash32.XXXXXX")
trap 'rm -rf "$work"' EXIT
cd "$work"

# GNU's own server first, then its mirror redirector; each with retries, as either can be slow.
fetch() { local f=$1
  curl -fsSL --retry 3 --retry-delay 5 -o "$f" "https://ftp.gnu.org/gnu/bash/$f" ||
    curl -fsSL --retry 3 --retry-delay 5 -o "$f" "https://ftpmirror.gnu.org/bash/$f"; }
fetch "bash-$VERSION.tar.gz"
fetch "bash-$VERSION.tar.gz.sig"
export GNUPGHOME="$work/gnupg"
mkdir -m 700 "$GNUPGHOME"
got=0
for i in 1 2 3; do
  if gpg --batch --keyserver hkps://keyserver.ubuntu.com --recv-keys "$KEY"; then got=1; break; fi
  echo "bash 3.2: fetching the signing key failed ($i of 3)"; sleep $((i * 5))
done
[ $got = 1 ] || { echo "bash 3.2: could not fetch signing key $KEY"; exit 1; }
gpg --batch --verify "bash-$VERSION.tar.gz.sig" "bash-$VERSION.tar.gz"

mkdir src
tar -xzf "bash-$VERSION.tar.gz" --strip-components=1 -C src
cd src
# gnu17, as gcc 15's C23 default reads the K&R definitions as taking no arguments. It goes in CC,
# and the warnings in CFLAGS_FOR_BUILD too, because builtins/mkbuiltins is compiled with
# $(CC_FOR_BUILD) and CFLAGS_FOR_BUILD, never CFLAGS.
relax='-Wno-error=implicit-int -Wno-error=implicit-function-declaration -Wno-error=incompatible-pointer-types -Wno-error=int-conversion'
CC='gcc -std=gnu17' CFLAGS="-O2 $relax" CFLAGS_FOR_BUILD="$relax" \
  ./configure --prefix="$prefix" --without-bash-malloc --disable-nls >configure.log 2>&1 ||
  { cat configure.log config.log; exit 1; }
# One job at a time: bash 3.2's Makefile races under -j, and its libraries' `ar` steps fail with
# "No such file" (tianon/docker-bash#45).
make y.tab.c >/dev/null
make builtins/libbuiltins.a >/dev/null
make >/dev/null
make install >/dev/null
v=$("$prefix/bin/bash" -c 'echo "$BASH_VERSION"')
case "$v" in "$VERSION"*) echo "built bash $v into $prefix/bin/bash" ;; *) echo "bash 3.2: the build reports $v, not $VERSION"; exit 1 ;; esac
