"""Package verified custom questions into a portable offline Eval Lab bank zip."""
import json, os, pathlib, sys, tempfile, zipfile

plan = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8'))
max_bytes = int(sys.argv[2])
out_zip = pathlib.Path(plan['outZip'])
folder = str(plan['folder']).strip('/\\')
if not folder or '/' in folder or '\\' in folder or folder in ('.', '..'):
    raise ValueError('Invalid archive folder name')
manifest = plan['manifest']
entries = plan['entries']


def safe_rel(rel):
    parts = rel.split('/')
    if not rel or '\\' in rel or rel.startswith('/') or any(p in ('', '.', '..') for p in parts):
        raise ValueError('Unsafe relative path')
    if parts[-1] == 'sources.private.json':
        raise ValueError('Private source file refused')
    return rel


total_bytes = 0
fd, tmp_zip = tempfile.mkstemp(prefix='export-bank-', suffix='.zip', dir=out_zip.parent)
os.close(fd)
try:
    with zipfile.ZipFile(tmp_zip, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        manifest_bytes = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
        total_bytes += len(manifest_bytes)
        if total_bytes > max_bytes:
            sys.exit(66)
        info = zipfile.ZipInfo(f'{folder}/distribution.json', date_time=(2026, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        zf.writestr(info, manifest_bytes)
        for item in entries:
            src_root = pathlib.Path(item['dir']).resolve(strict=True)
            rel_prefix = safe_rel(item['exportPath'])
            for rel_file in sorted(item['files']):
                clean_file = safe_rel(rel_file)
                src_file = src_root / clean_file
                if src_file.is_symlink() or not src_file.is_file():
                    raise ValueError('Refused non-regular file')
                resolved = src_file.resolve(strict=True)
                if not str(resolved).startswith(str(src_root) + os.sep):
                    raise ValueError('Path escape refused')
                data = resolved.read_bytes()
                total_bytes += len(data)
                if total_bytes > max_bytes:
                    sys.exit(66)
                arc_name = f'{folder}/{rel_prefix}/{clean_file}'
                zinfo = zipfile.ZipInfo(arc_name, date_time=(2026, 1, 1, 0, 0, 0))
                zinfo.compress_type = zipfile.ZIP_DEFLATED
                mode = resolved.stat().st_mode & 0o777
                zinfo.external_attr = (0o100000 | mode) << 16
                zf.writestr(zinfo, data)
    os.replace(tmp_zip, out_zip)
finally:
    if os.path.exists(tmp_zip):
        os.unlink(tmp_zip)

print(json.dumps({'ok': True, 'bytes': out_zip.stat().st_size, 'uncompressedBytes': total_bytes}))
