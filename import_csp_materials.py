import os
import sqlite3
import re
import shutil
import json

# Paths
todb_path = "/mnt/c/Users/arpandas/AppData/Roaming/CELSYSUserData/CELSYS/CLIPStudioPaintVer1_5_0/Tool/EditImageTool.todb"
cmdb_path = "/mnt/c/Users/arpandas/AppData/Roaming/CELSYSUserData/CELSYS/CLIPStudioCommon/MaterialDB/CatalogMaterial.cmdb"
material_base = "/mnt/c/Users/arpandas/AppData/Roaming/CELSYSUserData/CELSYS/CLIPStudioCommon/Material"
output_dir = "/mnt/d/projects/sloppainty/imported_assets"

os.makedirs(output_dir, exist_ok=True)

if not os.path.exists(todb_path):
    print(f"EditImageTool.todb not found at {todb_path}")
    exit(1)

# Connect to databases
conn = sqlite3.connect(todb_path)
cursor = conn.cursor()

conn_cmdb = None
cursor_cmdb = None
if os.path.exists(cmdb_path):
    conn_cmdb = sqlite3.connect(cmdb_path)
    cursor_cmdb = conn_cmdb.cursor()
    print("Successfully connected to CatalogMaterial.cmdb")

# Query Nodes (subtools) and their parameters in Variant table
cursor.execute("""
    SELECT Node.NodeName, Variant.BrushPatternImageArray, Variant.BrushSize, Variant.Opacity, Variant.BrushHardness
    FROM Variant
    JOIN Node ON Node._PW_ID = Variant._PW_ID
    WHERE Variant.BrushPatternImageArray IS NOT NULL;
""")

rows = cursor.fetchall()
print(f"Found {len(rows)} subtools with custom brush pattern references.")

# Regex to find UUIDs inside the binary blob (handles Celsys 10-4-4-4-10 formats)
uuid_pattern = re.compile(r'([0-9a-f]{8,12}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{10,12})', re.IGNORECASE)

imported_count = 0
imported_brushes = []
for name, pattern_blob, size, opacity, hardness in rows:
    if not name:
        continue
    
    # Decode blob to string to search for UUID
    try:
        blob_str = pattern_blob.decode('utf-16-le', errors='ignore')
    except Exception:
        blob_str = str(pattern_blob)
    
    # Fallback to general regex search in string
    match = uuid_pattern.search(blob_str)
    if not match:
        try:
            blob_str = pattern_blob.decode('utf-8', errors='ignore')
            match = uuid_pattern.search(blob_str)
        except Exception:
            pass
            
    if not match:
        continue
        
    uuid = match.group(1)
    
    # Look up actual material name in CatalogMaterial.cmdb
    material_name = None
    if cursor_cmdb:
        try:
            cursor_cmdb.execute("SELECT MaterialName FROM MaterialModifier WHERE CatalogUuid = ?;", (uuid,))
            res = cursor_cmdb.fetchone()
            if res:
                material_name = res[0]
        except Exception as e:
            print(f"Error looking up UUID {uuid}: {e}")
            
    display_name = material_name if material_name else name
    
    # Locate folder with UUID in Material base
    uuid_folder = None
    for root, dirs, files in os.walk(material_base):
        if uuid in dirs:
            uuid_folder = os.path.join(root, uuid)
            break
            
    if uuid_folder:
        thumbnail_path = os.path.join(uuid_folder, "thumbnail", "thumbnail.png")
        if os.path.exists(thumbnail_path):
            # Clean name for filename
            safe_name = "".join([c for c in display_name if c.isalpha() or c.isdigit() or c in " _-"]).strip()
            if not safe_name:
                safe_name = uuid[:10]
            dest_png = os.path.join(output_dir, f"{safe_name}.png")
            shutil.copy2(thumbnail_path, dest_png)
            print(f"Imported brush '{display_name}' (subtool: {name}):")
            print(f"  - Size: {size}")
            print(f"  - Opacity: {opacity}")
            print(f"  - Hardness: {hardness}")
            print(f"  - Saved stamp: {dest_png}")
            imported_brushes.append({
                "name": display_name,
                "size": size,
                "opacity": opacity,
                "hardness": hardness,
                "filename": f"{safe_name}.png"
            })
            imported_count += 1
            
print(f"\nSuccessfully imported {imported_count} Clip Studio Paint brush stamps into Sloppainty asset library!")

# Write to src/imported_brushes.json
json_path = "/mnt/d/projects/sloppainty/src/imported_brushes.json"
with open(json_path, "w", encoding="utf-8") as f:
    json.dump(imported_brushes, f, indent=2, ensure_ascii=False)
print(f"Saved metadata to {json_path}")

conn.close()
if conn_cmdb:
    conn_cmdb.close()
