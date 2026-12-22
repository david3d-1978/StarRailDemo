# GitLab 限速友好版：请求间隔 + 429 指数退避
import urllib.request, urllib.parse, json, os, time

DELAY = 2.5  # 每次请求间隔秒

def fetch(path, dest):
    enc = urllib.parse.quote(path, safe='')
    url = f'https://gitlab.com/api/v4/projects/Dimbreath%2Fturnbasedgamedata/repository/files/{enc}/raw?ref=main'
    wait = 5
    for attempt in range(8):
        try:
            time.sleep(DELAY)
            req = urllib.request.Request(url, headers={'User-Agent':'curl/8'})
            data = urllib.request.urlopen(req, timeout=90).read()
            if len(data) < 100:
                print('suspicious tiny response', len(data), path.split('/')[-1])
            open(dest,'wb').write(data)
            return True
        except Exception as e:
            msg = str(e)
            if '404' in msg:
                print('404 (not exists):', path.split('/')[-1])
                return False
            print('retry in', wait, 's:', path.split('/')[-1], e)
            time.sleep(wait)
            wait = min(wait * 2, 120)
    print('FAIL', path)
    return False

def dl(stage, outdir):
    os.makedirs(outdir + '/blocks', exist_ok=True)
    base = f'Stages/Outputs/Chapter01/Stages/{stage}'
    main = f'{base}/{stage}.json'
    if not fetch(main, f'{outdir}/{stage}.json'):
        print('MAIN FAIL', stage); return False
    try:
        d = json.load(open(f'{outdir}/{stage}.json',encoding='utf8'))
    except Exception as e:
        print('MAIN JSON invalid:', stage, e); return False
    blocks = []
    for b in d.get('BlockNodeConfigList',[]):
        bn = b.get('BlockName') or b.get('Name','')
        if bn: blocks.append(bn)
    print(stage, '-> blocks:', blocks)
    ok = 0
    for bn in blocks:
        if fetch(f'{base}/Blocks/{bn}.json', f'{outdir}/blocks/{bn}.json'):
            ok += 1
    print(f'DONE {outdir}: {ok}/{len(blocks)} blocks')
    return True

jobs = [
    ('machinehouse','Chap01_INT_MachineHouse_01_StageData'),
    ('undercity','Chap01_ADV_Area_UnderCity_01_StageData'),
    ('m201','Chap01_MAZ_M201_MainLine_01_StageData'),
    ('hotel_corridor','Chap01_INT_Hotel_01_Corridor_StageData'),
    ('hotel_lobby','Chap01_INT_Hotel_01_Lobby_StageData'),
    ('hotel_room','Chap01_INT_Hotel_01_Room_StageData'),
]
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'layout')
for sid, stage in jobs:
    dl(stage, os.path.join(root, sid))
print('ALL DONE')
