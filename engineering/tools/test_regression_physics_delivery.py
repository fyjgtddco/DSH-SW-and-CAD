"""离线验证解析梁、网格拓扑、求解降级与 DXF。"""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import ezdxf
import numpy as np
import ac_validate
import physics_bridge as bridge
import feapy_solver

mesh = bridge.mesh_adapter
fea = bridge.fea_solver


def test_beams():
    for solver, stress, displacement in [
        (mesh.analytical_beam_cantilever, 60, 0.2),
        (mesh.analytical_simply_supported_beam, 15, 0.0125),
    ]:
        got = solver(100, 10, 10, 100, 200000)
        assert got['max_stress_mpa'] == stress and got['max_deflection_mm'] == displacement, got
    case = dict(material=dict(name='example', youngs_modulus_mpa=200000, yield_strength_mpa=None),
                design_domain=dict(bounds=dict(x_max=100, y_max=10, z_max=10)),
                loads=[dict(type='concentrated_force', magnitude_n=100)])
    with TemporaryDirectory() as directory:
        got = fea.solve_fea(case, output_dir=directory, backend='analytical')
        assert got['gates']['SAFETY_FACTOR']['status'] == 'N/A' and got['safety_factor'] is None
        assert got['overall'] != 'PASS' and got['material_guard']['problems']
        with patch.object(fea, 'solve_feapy', return_value={'ok':False,'error':'fixture'}):
            got, note = bridge._prefer_l1_backend(case, directory)
            assert got['method'] == 'analytical' and 'L0' in note and got['l1_upgrade_error'] == 'fixture'
        got = fea.solve_fea(case, output_dir=directory, backend='calculix')
        assert not got['ok'] and got['code'] == 'BACKEND_UNAVAILABLE'


def test_mesh():
    for n in (1, 3):
        nodes, cells = feapy_solver.mesh_box(0, 1, 0, 1, 0, 1, n, n, n)
        assert len({tuple(sorted(c)) for c in cells}) == 6*n**3
        volumes = np.linalg.det(nodes[cells[:,1:]] - nodes[cells[:,0,None]]) / 6
        assert np.all(volumes > 0) and np.isclose(volumes.sum(), 1), volumes
    if mesh.check_gmsh_available():
        import gmsh
        with TemporaryDirectory() as directory:
            step, msh = [Path(directory)/name for name in ('test part.step','test part.msh')]
            gmsh.initialize()
            try:
                gmsh.option.setNumber('General.Terminal', 0)
                gmsh.model.occ.addBox(0,0,0,1,1,1)
                gmsh.model.occ.synchronize()
                gmsh.write(str(step))
            finally:
                gmsh.finalize()
            result = mesh.generate_mesh_gmsh(str(step), str(msh))
            assert result['ok'] and msh.stat().st_size, result
            print('Gmsh mesh OK')


def test_dxf():
    with TemporaryDirectory() as directory:
        path = Path(directory)/'example.dxf'
        doc = ezdxf.new(setup=True)
        for layer in ('OUTLINE','THIN','CENTER','HIDDEN','DIM','TEXT'):
            if layer not in doc.layers:
                doc.layers.add(layer)
        def check():
            doc.saveas(path)
            return ac_validate.validate_dxf(str(path))
        empty = check()
        assert empty['summary']['status'] == 'FAILED' and empty['summary']['checks_skipped']
        dim = doc.modelspace().add_linear_dim(base=(0,3),p1=(0,0),p2=(10,0),dimstyle='Standard').dimension
        for text, expected in [('20','FAILED'),('10±0.1','PASSED'),('2×10','PASSED'),('TBD','REVIEW')]:
            dim.dxf.text = text
            got = check()
            assert got['summary']['status'] == expected, got['issues']
        doc.dimstyles.get('Standard').dxf.dimlfac = 100
        dim.dxf.text = '1000'
        assert check()['summary']['status'] == 'PASSED'


if __name__ == '__main__':
    test_beams()
    test_mesh()
    test_dxf()
    print('physics and DXF OK')
