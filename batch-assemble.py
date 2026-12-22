import json, urllib.request, os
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
        fp=rf'.\dataservice\SrData\descriptors\{name}_00.json'
        dd=json.load(open(fp,encoding='utf8'))
        body=[m for m in mats if 'body' in m.lower()]
        face=next((m for m in mats if 'face' in m.lower() and 'mask' not in m.lower()),False)
        hair=next((m for m in mats if 'hair' in m.lower()),False)
        weap=next((m for m in mats if 'weapon' in m.lower()),False)
        dd['meshes']={'Body':body or False,'Face':face,'Face_Mask':False,'Hair':hair,'Weapon':False,'Weapon1':False}
        json.dump(dd,open(fp,'w',encoding='utf8'),ensure_ascii=False,indent=2)
        import shutil
        shutil.copy(fp,rf'.\dataservice\SrData\bin\Release\net10.0\descriptors\{name}_00.json')
        os.remove(rf'.\data\srd-cache\manifest_{name}_00.json') if os.path.exists(rf'.\data\srd-cache\manifest_{name}_00.json') else None
        print(name,'meshes回填:',body,face,hair)
    except Exception as e:
        print(name,'EXC',str(e)[:100])
