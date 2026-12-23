"""Build the exact GitHub archive in a networkless, disposable filesystem."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT.parent
SHA = r"[0-9a-f]{40}"


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as file:
        for block in iter(lambda: file.read(1024**2), b""):
            h.update(block)
    return h.hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def extract(archive, target, sha):
    prefix = "lqf0624-tileSim-" + sha
    size = 0
    with tarfile.open(archive, "r:gz") as source:
        require(source.pax_headers.get("comment")==sha, "Git archive identity mismatch")
        for i, member in enumerate(source):
            path = Path(member.name)
            size += member.size
            require(i < 100000 and size < 2**30 and path.parts and path.parts[0] == prefix
                    and ".." not in path.parts and (member.isfile() or member.isdir()), "Invalid archive")
            destination = target.joinpath(*path.parts[1:])
            if member.isdir():
                destination.mkdir(parents=True, exist_ok=True)
            else:
                destination.parent.mkdir(parents=True, exist_ok=True)
                with destination.open("xb") as out:
                    shutil.copyfileobj(source.extractfile(member), out)
                destination.chmod(0o500 if member.mode & 0o111 else 0o400)


def checkout(src, sha):
    # Reconstitute a shallow checkout from the private GitHub archive. Only use
    # a commit if both git write-tree and git hash-object match the upstream.
    meta=json.loads((ROOT/"queue"/(sha+".git.json")).read_text())
    commit=meta["commit"]
    def git(*args,body=None):
        return subprocess.check_output(["git","-C",str(src),*args],input=body,
                   env={"PATH":"/usr/bin:/bin","GIT_CONFIG_NOSYSTEM":"1","HOME":"/nonexistent"}).decode().strip()
    require(not (src/".git").exists(),"Unexpected git metadata")
    git("init","-q")
    git("add","--force","--all")
    for path,ref in meta["gitlinks"].items():
        require(re.fullmatch(SHA,ref) and re.fullmatch(r"[a-zA-Z0-9._/-]+",path),"Invalid submodule")
        git("update-index","--add","--cacheinfo","160000",ref,path)
    tree=git("write-tree")
    require(tree==commit["tree"]["sha"],"Source tree differs from GitHub")
    v=commit["verification"]
    candidates=[]
    if v.get("payload") and v.get("signature"):
        h,m=v["payload"].split("\n\n",1)
        for sig in (v["signature"],v["signature"].rstrip()):
            candidates.append(h+"\ngpgsig "+sig.replace("\n","\n ")+"\n\n"+m)
    else:
        from datetime import datetime
        h="tree "+tree+"\n"+"".join("parent "+p["sha"]+"\n" for p in commit["parents"])
        def person(key):
            row=commit[key]
            stamp=int(datetime.fromisoformat(row["date"].replace("Z","+00:00")).timestamp())
            return f"{key} {row['name']} <{row['email']}> {stamp} "
        # GitHub's JSON normalizes timestamps to UTC and omits the final newline.
        zones=[f"{'+' if i>=0 else '-'}{abs(i)//4:02}{abs(i)%4*15:02}" for i in range(-48,57)]
        authors,committers=person("author"),person("committer")
        candidates=(h+authors+a+"\n"+committers+b+"\n\n"+commit["message"]+end
                    for a in zones for b in zones for end in ("\n",""))
    raw=next((x for x in map(str.encode,candidates) if hashlib.sha1(b"commit %d\0"%len(x)+x).hexdigest()==sha),None)
    require(raw and git("hash-object","-w","-t","commit","--stdin",body=raw)==sha,"Git commit mismatch")
    (src/".git/shallow").write_text(sha+"\n")
    git("update-ref","--no-deref","HEAD",sha)
    require(git("rev-parse","HEAD")==sha,"Wrong HEAD")


def sandbox(source, output, *command, capture=False):
    args = ["bwrap", "--unshare-all", "--die-with-parent", "--new-session", "--cap-drop", "ALL",
            "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib",
            "--symlink", "usr/lib64", "/lib64", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
            "--ro-bind", "/etc/ld.so.cache", "/etc/ld.so.cache", ("--bind" if command[0]=="ctest" else "--ro-bind"), str(source), "/src",
            "--bind", str(output), "/out", "--chdir", "/out", "--", *command]
    return subprocess.run(args, check=True, stdout=subprocess.PIPE if capture else None, env={"PATH": "/usr/bin:/bin", "HOME": "/tmp", "TMPDIR": "/tmp",
                                          "LANG": "C.UTF-8", "OMP_NUM_THREADS": "1"}, timeout=15 if capture else 3600).stdout


def verify_tests(report, baseline):
    tests = ET.parse(report).findall(".//testcase")
    names = {t.get("name") for t in tests}
    expected = {t.get("name") for t in ET.parse(baseline).findall(".//testcase")}
    require(expected and expected <= names, "Missing baseline tests: " + str(sorted(expected - names)))
    require(len(names) == len(tests) and all(t.get("status") == "run" and not any(
        t.find(k) is not None for k in ("failure", "error", "skipped")) for t in tests), "Incomplete test run")
    return len(tests)


def relocate(source, destination):
    # Linux requires write access to a directory when updating its parent.
    # Only the outer directory changes mode. All packaged files stay read-only.
    source.chmod(0o700)
    try:
        source.rename(destination)
    finally:
        (destination if destination.exists() else source).chmod(0o500)


def seal(folder):
    for path in folder.rglob("*"):
        require(not path.is_symlink(),"Unexpected symlink")
        path.chmod(0o500 if path.is_dir() or path.stat().st_mode & 0o100 else 0o400)
    folder.chmod(0o500)


def build(sha, checksum, jobs):
    require(re.fullmatch(SHA, sha) and 1 <= jobs <= 16, "Invalid revision or job count")
    archive = ROOT / "queue" / (sha + ".tar.gz")
    require(digest(archive) == checksum, "Source archive checksum mismatch")
    require(shutil.disk_usage(ROOT).free > 20 * 1024**3, "Less than 20 GiB available")
    destination = ROOT / "artifacts" / sha
    require(not destination.exists(), "Use existing verified artifact")
    with tempfile.TemporaryDirectory(dir=ROOT / "builds") as tmp:
        folder = Path(tmp)
        src, out = folder / "source", folder / "build"
        out.mkdir()
        print("::source", sha, flush=True)
        extract(archive, src, sha)
        checkout(src,sha)
        print("::configure", flush=True)
        sandbox(src, out, "cmake", "-S", "/src", "-B", "/out", "-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release",
                "-DBUILD_TESTING=ON")
        print("::compile", flush=True)
        sandbox(src, out, "cmake", "--build", "/out", "--parallel", str(jobs))
        cli = out / "TileSimCLI"
        require(cli.is_file() and not cli.is_symlink() and os.access(cli, os.X_OK), "Missing CLI")
        binary = digest(cli)
        capabilities = json.loads(sandbox(src, out, "/out/TileSimCLI", "capabilities", capture=True))
        require(isinstance(capabilities,dict) and capabilities.get("schema_version")=="tilesim.runtime_capabilities.v1", "Unsupported runtime capabilities")
        capabilities_sha256 = hashlib.sha256(
            json.dumps(capabilities, sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()
        print("::ctest", flush=True)
        sandbox(src, out, "ctest", "--output-on-failure", "--no-tests=error", "--output-junit", "/out/ctest.xml", "-j1")
        report = out / "ctest.xml"
        require(not report.is_symlink() and report.is_file() and report.stat().st_size < 64*1024**2, "Bad test report")
        count = verify_tests(report, BASE / "ctest.xml")
        require(not cli.is_symlink() and binary == digest(cli), "Executable changed during tests")
        release = folder / "release"
        release.mkdir()
        extract(archive,release / "backend",sha)
        for file in (cli, report):
            shutil.copyfile(file, release / file.name)
        (release / "TileSimCLI").chmod(0o500)
        meta = {"deployment_mode":"packaged","source_ref":sha,"backend_source_revision":sha,
                "build_revision":sha,"tilesim_cli_digest":binary,"source_archive_sha256":checksum,
                "ctest_passed":count,"ctest_sha256":digest(report),
                "runtime_capabilities":capabilities,"runtime_capabilities_sha256":capabilities_sha256,
                "schema_set_revision":json.loads((BASE/"current/candidate.json").read_text())["schema_set_revision"]}
        (release / "verified-backend.json").write_text(json.dumps(meta,indent=2)+"\n")
        seal(release)
        relocate(release, destination)
        print("::built", count, binary, flush=True)


if __name__ == "__main__":
    build(sys.argv[1], sys.argv[2], int(sys.argv[3]))
