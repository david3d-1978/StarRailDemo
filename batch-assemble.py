import json, urllib.request, os, shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA_SERVICE = ROOT / 'dataservice' / 'SrData'
targets=['gepard','danheng','bronya','seele','klara']
for name in targets:
    try:
        d=json.load(urllib.request.urlopen(f'http://127.0.0.1:5290/srd/character/{name}_00',timeout=180))
        if 'error' in d:
            print(name,'ERROR',d.get('error','')[:80],d.get('trace','')[:150])
            continue
        mats=sorted(d.get('materials',{}).keys())
        print(name,'OK clips',len(d.get('clips',{})),'mats',len(mats),mats[:6])
        # 回填meshes映射
        fp=DATA_SERVICE / 'descriptors' / f'{name}_00.json'
        dd=json.load(open(fp,encoding='utf8'))
        body=[m for m in mats if 'body' in m.lower()]
        face=next((m for m in mats if 'face' in m.lower() and 'mask' not in m.lower()),False)
        hair=next((m for m in mats if 'hair' in m.lower()),False)
        dd['meshes']={'Body':body or False,'Face':face,'Face_Mask':False,'Hair':hair,'Weapon':False,'Weapon1':False}
        json.dump(dd,open(fp,'w',encoding='utf8'),ensure_ascii=False,indent=2)
        shutil.copy(fp,DATA_SERVICE / 'bin' / 'Release' / 'net10.0' / 'descriptors' / f'{name}_00.json')
        cache=ROOT / 'data' / 'srd-cache' / f'manifest_{name}_00.json'
        if cache.exists():
            cache.unlink()
        print(name,'meshes回填:',body,face,hair)
    except Exception as e:
        print(name,'EXC',str(e)[:100])
