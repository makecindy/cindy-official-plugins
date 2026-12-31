"""Exercise the production routing functions without native transport dependencies."""
import ast
from pathlib import Path

source = Path(__file__).resolve().parents[2] / 'cindy-simulator/node/physical/realtime.py'
tree = ast.parse(source.read_text())
functions = [node for node in tree.body if isinstance(node, ast.FunctionDef)
             and node.name in ('display_screen', 'select_touchscreen')]
scope = {}
exec(compile(ast.Module(body=functions, type_ignores=[]), str(source), 'exec'), scope)
select = scope['select_touchscreen']
screen_of = scope['display_screen']
cover = dict(type={'integrated': {}}, displayId=1, uniqueId='cover', active=False,
             bounds=[[0, 0], [1398, 2034]], pointScale=3, currentOrientation='rot0', primary=True)
inner = dict(type={'integrated': {}}, displayId=2, uniqueId='inner', active=True,
             bounds=[[0, 0], [2007, 2853]], pointScale=3, currentOrientation='rot90')
services = [dict(PrimaryUsagePage=13, PrimaryUsage=4, displayUUID=identity, _ServiceID=id)
            for identity, id in [('cover', 257), ('inner', 258)]]
assert screen_of(inner) == dict(displayId=2, width=951, height=669, rotation='rot90')
assert select([cover, inner], services, screen_of(inner)) == 258
assert select([dict(cover, active=True), dict(inner, active=False)], services, screen_of(cover)) == 257
single = dict(cover, active=True); single.pop('uniqueId')
single_service = dict(services[0]); single_service.pop('displayUUID')
assert select([single], [single_service], screen_of(single)) == 257
for displays, candidates, expected in [
    ([cover, inner], [services[0]], 'TOUCHSCREEN_UNAVAILABLE'),
    ([cover, inner], services + [services[1]], 'TOUCHSCREEN_UNAVAILABLE'),
    ([cover, inner], [single_service], 'TOUCHSCREEN_UNAVAILABLE'),
    ([dict(cover, active=True), dict(inner, active=False)], services, 'SCREEN_CHANGED'),
]:
    try:
        select(displays, candidates, screen_of(inner))
    except ValueError as error:
        assert str(error) == expected
    else:
        raise AssertionError('ambiguous or stale panel must not receive input')
print('routing passed')
