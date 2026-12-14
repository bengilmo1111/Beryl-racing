"""Build the editable Beryl coachwork and the game GLB. Run Blender -b -t 4 -P scripts/build-beryl.py."""
from pathlib import Path
from math import sin, cos, pi, copysign, atan2
import json
import subprocess
import bpy
import bmesh
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[1]
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 60
scene.tool_settings.transform_pivot_point = 'MEDIAN_POINT'
# Body stations use the existing wheel rig's coordinates. Blender works in metres.
unit = 1 / 57.9
def xyz(x, h, z):
    return Vector((x * .86, -z, h)) * unit

def material(name, rgb, metal=0, rough=.35):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*rgb, 1)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = m.diffuse_color
    bsdf.inputs['Metallic'].default_value = metal
    bsdf.inputs['Roughness'].default_value = rough
    return m

paint = material('Enamel', (.005,.405,.88),.24,.25)
chrome = material('Brightwork', (.75,.83,.87),.82,.17)
seal = material('Rubber', (.012,.021,.025))
glass = material('Glass', (.048,.117,.16),.32,.14)
seam = material('Panel gap', (.006,.098,.144))
red = material('Coachline', (.64,.018,.014))
def activate(obj):
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj

def skin(name, rows, mat=paint, closed=True, caps=True):
    n = len(rows[0])
    faces = []
    for i in range(len(rows)-1):
        for j in range(n if closed else n-1):
            a, b = i*n+j, i*n+(j+1)%n
            faces.append((a,b,b+n,a+n))
    if caps:
        end = (len(rows)-1)*n
        faces.extend([tuple(reversed(range(n))), tuple(range(end,end+n))])
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([xyz(*p) for row in rows for p in row], [], faces)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name,mesh)
    scene.collection.objects.link(obj)
    mesh.materials.append(mat)
    for f in mesh.polygons:
        f.use_smooth = True
    return obj

def tube(name, points, r, mat, loop=False):
    curve = bpy.data.curves.new(name,'CURVE')
    curve.dimensions = '3D'
    curve.bevel_depth = r*unit
    curve.bevel_resolution = 0
    curve.resolution_u = 2
    path = curve.splines.new('POLY')
    path.points.add(len(points)-1)
    for v,p in zip(path.points,points):
        v.co = (*xyz(*p),1)
    path.use_cyclic_u = loop
    obj = bpy.data.objects.new(name,curve)
    scene.collection.objects.link(obj)
    curve.materials.append(mat)
    return obj

def rounded(v, power):
    return copysign(abs(v)**(2/power),v)

def section(z,w,base,top,cx=0,power=3.5):
    return [(cx+w*rounded(cos(a),power), (top+base+(top-base)*rounded(sin(a),power))/2,z)
            for a in (i*pi/16 for i in range(32))]

# Subdivision stays editable ahead of the wheel well cutters in the master.
def smooth(obj, levels=1):
    sub = obj.modifiers.new('Pressed steel','SUBSURF')
    sub.levels = sub.render_levels = levels
    return obj

cutters = []
for z in [-67.456,55.488]:
    # Vertical returns below axle level keep the sill clear of the tyre.
    arc = [(22.3+24.9*sin(t*pi/32), z+24.9*cos(t*pi/32)) for t in range(33)]
    arc += [(-4,z-24.9),(-4,z+24.9)]
    for sign in [-1,1]:
        tool = skin('Wheel well', [[(x*sign,h,d) for h,d in arc] for x in [32,70]],seal)
        tool.display_type = 'WIRE'
        tool.hide_render = True
        tool.hide_set(True)
        cutters.append((sign,z,tool))

def arches(obj,side=0,front=None):
    for sx,z,tool in cutters:
        if side and side!=sx or front is not None and (z<0)!=front: continue
        cut = obj.modifiers.new('Wheel arch','BOOLEAN')
        cut.operation = 'DIFFERENCE'
        cut.object = tool
    bevel = obj.modifiers.new('Rolled edges','BEVEL')
    bevel.width = .009
    bevel.segments = 2
    bevel.limit_method = 'ANGLE'
    bevel.angle_limit = .72
    bevel.use_clamp_overlap = True
    bevel.harden_normals = True

# Roll the bonnet down towards the lamps while retaining the original
# lower shell and arch widths. Blend the crown away at the windscreen.
def body_section(z,w,base,top,crown=0):
    return [(x,h + crown*(1-(x/w)**2) if h > (top+base)/2 else h,d)
            for x,h,d in section(z,w,base,top)]

body = smooth(skin('body-shell',[body_section(*row) for row in [
    (-108.9,8,29,37,1),(-108.7,16,24,44,2),(-108,23,20,52,5),(-104,27,18,56,6),
    (-97,29,17,59,6),(-85,31,17,60,6.5),(-65,36,16,61,6),
    (-49,40,15,62,4),(-40,43,15,63,1.5),(-34,46,14,64),(-22,48,14,64),
    (4,48.5,14,64),(30,48,14,64),(52,46,15,65),(68,43,16,65),
    (79,41,17,62),(91,39,18,57),(100,38,19,49),(107,36,21,39),
    (110,34,22,30),(110,32,23,26)]]))
arches(body)
front_wings = {}
for side in [-1,1]:
    for front,stations in [(True,[
        (-104,39,6,26,50),(-102,39,11,22,54),(-94,39,15,16,56),
        (-78,39,17,14,53),(-57,39,17,14,52.5),(-40,39,16,14,52),
        # The front pressing continues across the hinge line and fades
        # into the door in a rounded teardrop just ahead of the B pillar.
        (-30,40,15,14,52),(-19,41,13,15,50),(-9,42,10,16,46),
        (-3,42,8,19,41),(1,42,6,23,36),(3,42,3,26,33)]),
        (False,[(21,41,6,15,28),(26,41,11,13,42),(34,41,14,13,51),
        (48,41,15,13,53),(62,41,15,13,53),(77,41,15,14,52),
        (92,41,14,16,49),(103,41,11,19,41),(108,41,7,21,33),
        (109,41,4,23,28)])]:
        wing = smooth(skin(('Front' if front else 'Rear')+' wing',
            [section(z,w,b,t,x*side,2.65) for z,x,w,b,t in stations]))
        arches(wing,side,front)
        if front: front_wings[side] = wing

# Rounded four-door roof. Glass, gutter and quarterlights all use its surface.
roof = [(55,46,-45,81),(62,45,-40,76),(66,44,-36,73),(72,43,-32,70),
        (78,42,-28,66),(83,41,-24,62),(86,39,-21,58),(89,34,-16,53),
        (91,25,-10,46),(92,14,-2,39),(92.3,6,9,30)]
power = 4.6
def cabin_ring(h,w,f,b):
    return [(w*rounded(cos(a),power),h,(f+b+(b-f)*rounded(sin(a),power))/2)
            for a in (i*pi/32 for i in range(64))]
smooth(skin('cabin-shell',[cabin_ring(*r) for r in roof]))
def cabin(h):
    for a,b in zip(roof,roof[1:]):
        if h<=b[0]:
            w,f,r = [u+(v-u)*(h-a[0])/(b[0]-a[0]) for u,v in zip(a[1:],b[1:])]
            return w,(f+r)/2,(r-f)/2

def pane(name, surface, frame, radius=.91):
    rows = [[surface(i/16,j/6) for i in range(17)] for j in range(7)]
    skin(name,rows,glass,False,False)
    edge = rows[0]+[r[-1] for r in rows[1:-1]]+rows[-1][::-1]+[r[0] for r in rows[-2:0:-1]]
    tube(name+' seal',edge,radius,frame,True)

for side in [-1,1]:
    def screen(u,v):
        t = 2*u-1
        h = (66 if side==1 else 65)+v*18.3 - 1.6*t*t + (1-2*v)*2.7*t**12
        w,c,d = cabin(h)
        x = t*(35.2-2.2*v-.92*(2*v-1)**6)
        return x,h,c+side*(d*(1-abs(x/w)**power)**(1/power)+.93)
    pane('rear-window' if side==1 else 'Windscreen',screen,seal if side==1 else chrome)
    if side == -1:
        for u in [.31,.73]:
            tube('Wiper blade',[screen(u+i*.024,.17+i*.009) for i in range(-5,6)],.53,seal)
            tube('Wiper arm',[screen(u+.10,.015),screen(u,.17)],.39,chrome)
    for front in [True,False]:
        def sideglass(u,v):
            # Straight sill and centre pillar, curved only at the outer roof corners.
            outer = 1-u if front else u
            h = 63.5 + 19*v - (3 if front else 6)*v*outer**6
            w,c,d = cabin(h)
            a,b = (-31+12*v,11) if front else (15,57-5*v)
            z = a+(b-a)*u
            return side*(w*(1-abs((z-c)/d)**power)**(1/power)+.85),h,z
        pane('Door glass',sideglass,chrome,.34)
        if front:
            # Keep the quarterlight divider vertical as the windscreen rakes back.
            tube('Vent pillar',[sideglass((16-12*v)/(42-12*v),v)
                                for v in (j/6 for j in range(7))],.44,chrome)
    tube('Rain gutter',[(side*(41.5*(1-abs((z-19)/43)**power)**(1/power)),84,z)
                        for z in range(-17,56,2)],.5,paint)

# Trace trim on the evaluated metal, including the return into the rear arch.
bpy.context.view_layer.update()
deps = bpy.context.evaluated_depsgraph_get()
shell = body.evaluated_get(deps)
def flank(sign,h,z,offset=.4,follow_wing=False):
    ok,p,_,_ = shell.ray_cast(xyz(70*sign,h,z),Vector((-sign,0,0)))
    assert ok, (h,z)
    if follow_wing and h < 54:
        # Follow the outer metal so the shut line remains continuous.
        wing = front_wings[sign].evaluated_get(deps)
        hit,q,_,_ = wing.ray_cast(xyz(70*sign,h,z),Vector((-sign,0,0)))
        if hit and sign*q.x > sign*p.x: p = q
    return p.x/unit/.86+sign*offset,h,z
handle_height = 54.5
for sign in [-1,1]:
    tube('Bonnet shut',[flank(sign,54,z,.2) for z in range(-70,-31,2)],.34,seam)
    tube('Red pinstripe',[flank(sign,handle_height,z) for z in range(-66,65,2)],.41,red)
    tube('Waist moulding',[flank(sign,handle_height+.85,z) for z in range(-65,65,2)],.58,paint)
    for top,bottom in [(-30,-27),(13,13),(57,27)]:
        tube('Door shut',[flank(sign,h,bottom+(top-bottom)*((h-16)/44)**2,.18,follow_wing=top == -30)
                          for h in range(16,61,1 if top == -30 else 2)],.24,seam)
    tube('Sill',[flank(sign,16,z) for z in range(-33,30,2)],1.15,paint)
    for z in [4,37]:
        tube('Door pull',[flank(sign,handle_height,z+i,2.1 if abs(i)<5 else .25)
                          for i in [-5,-4,0,4,5]],.89,chrome)
spine=[]
for z in range(-107,-39,2):
    hit,p,_,_=shell.ray_cast(xyz(0,100,z),Vector((0,0,-1)))
    spine.append((0,p.z/unit+.25,z))
tube('Bonnet bead',spine,.6,chrome)

activate(body)
scene.render.engine = "CYCLES"
(ROOT/'art').mkdir(exist_ok=True)
bpy.context.preferences.filepaths.save_version = 0
bpy.ops.export_scene.gltf(filepath=str(ROOT/'public/assets/beryl-body.glb'),
    export_format='GLB',use_visible=True,export_apply=True,export_yup=True,
    export_texcoords=False,export_cameras=False,export_lights=False)

# Include a renderable preview in the .blend, separate from the exported kit.
fittings = bpy.data.collections.new('Preview | game fittings and rolling stock')
scene.collection.children.link(fittings)
decals = material('Beryl markings', (1,1,1))
tree = decals.node_tree
tex = tree.nodes.new('ShaderNodeTexImage')
tex.image = bpy.data.images.load(str(ROOT/'public/assets/beryl-rear-details.png'))
tex.image.pack()
bsdf = tree.nodes.get('Principled BSDF')
tree.links.new(tex.outputs['Color'],bsdf.inputs['Base Color'])
tree.links.new(tex.outputs['Alpha'],bsdf.inputs['Alpha'])
finishes = {'dbe6e3':chrome, '13bdf0':paint}
wheels = {}
for part in json.loads(subprocess.check_output(['node',str(ROOT/'scripts/beryl-fittings.mjs')])):
    pos,indices = part['pos'],part['index']
    vertices = [(pos[i],-pos[i+2],pos[i+1]) for i in range(0,len(pos),3)]
    faces = [indices[i:i+3] for i in range(0,len(indices),3)]
    mesh = bpy.data.meshes.new(part['name'])
    mesh.from_pydata(vertices,[],faces)
    obj = bpy.data.objects.new(part['name'],mesh)
    fittings.objects.link(obj)
    if part['wheel']:
        k = part['wheel']
        if k not in wheels:
            axle = bpy.data.objects.new('Wheel pivot '+str(k),None)
            fittings.objects.link(axle)
            axle.location = xyz((-1 if k%2 else 1)*46.24,22.304,-67.456 if k<3 else 55.488)
            axle.empty_display_size = .1
            wheels[k] = axle
        obj.parent = wheels[k]
        obj.location = -obj.parent.location
    if part['uv']:
        layer = mesh.uv_layers.new()
        for loop in mesh.loops:
            i = 2*loop.vertex_index
            layer.data[loop.index].uv = part['uv'][i:i+2]
        mesh.materials.append(decals)
    else:
        key = part['hex']
        if key not in finishes:
            finishes[key] = material('Trim '+key,part['colour'],0,.27)
        mesh.materials.append(finishes[key])
        for f in mesh.polygons: f.use_smooth=True

studio = bpy.data.collections.new('Preview | studio')
scene.collection.children.link(studio)
def studio_object(name,data,pos):
    obj = bpy.data.objects.new(name,data)
    studio.objects.link(obj)
    obj.location = pos
    obj.rotation_euler = (Vector((0,0,.8))-obj.location).to_track_quat('-Z','Y').to_euler()
    return obj

cam = studio_object('Rear three-quarter',bpy.data.cameras.new('Portrait'),(-4.8,-7.1,3.15))
scene.camera = cam
cam.data.lens = 61
ground = bpy.data.meshes.new('Floor')
ground.from_pydata([(-100,-100,0),(100,-100,0),(100,100,0),(-100,100,0)],[],[(0,1,2,3)])
floor = bpy.data.objects.new('Floor',ground)
studio.objects.link(floor)
ground.materials.append(material('Warm grey',(.40,.42,.43),0,.82))
scene.world = bpy.data.worlds.new('Overcast')
scene.world.color = (.46,.54,.63)
for i,pos in enumerate([(-4,-3,6),(3,2,5),(4,-4,2.5)]):
    lamp = bpy.data.lights.new('Softbox','AREA')
    lamp.energy = [440,560,185][i]
    lamp.shape = 'RECTANGLE'
    lamp.size, lamp.size_y = 4, 1.6
    studio_object('Softbox',lamp,pos)
studio.hide_viewport = True
scene.render.resolution_x = 1200
scene.render.resolution_y = 800
scene.render.resolution_percentage = 100
scene.cycles.samples = 24
scene.cycles.use_denoising = True
for area in bpy.context.screen.areas:
    if area.type == 'VIEW_3D':
        view = area.spaces.active
        view.region_3d.view_distance = 6.3
        view.region_3d.view_location = (0,0,.8)
        view.region_3d.view_rotation = cam.rotation_euler.to_quaternion()
        view.shading.color_type = 'MATERIAL'
        view.overlay.show_overlays = False
bpy.ops.object.select_all(action='DESELECT')
bpy.ops.wm.save_as_mainfile(filepath=str(ROOT/'art/Beryl.blend'),compress=True)
