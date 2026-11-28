"""Grid calibration from library map titles (ML2). Pure - no database needed:

    cd Server; .venv/Scripts/python.exe -m pytest tests/test_map_grid.py tests/test_map_suggest.py
"""
import unittest

from app.services.map_grid import fit_cells, grid_size_for, parse_cell_dims, plan_map_grid


class ParseCellDims(unittest.TestCase):
    def test_bracket_and_paren_forms(self):
        self.assertEqual(parse_cell_dims("Mine Entrance [24x34]"), [(24, 34)])
        self.assertEqual(parse_cell_dims("Forest Path (30x30) Public Post | Dice Grimorium"), [(30, 30)])
        self.assertEqual(parse_cell_dims("[OC] Valkharana sacred place [54X106]"), [(54, 106)])
        self.assertEqual(parse_cell_dims("Cave_Pit_Goblin_[25x40] - Variants"), [(25, 40)])
        self.assertEqual(parse_cell_dims("Ice [ 26 × 50 ]"), [(26, 50)])

    def test_several_areas(self):
        self.assertEqual(parse_cell_dims("Forgotten Chapel - Graveyard [30x44] & Crypt [26x34]"), [(30, 44), (26, 34)])

    def test_pixel_sizes_and_noise_are_ignored(self):
        self.assertEqual(parse_cell_dims("1424808466007.jpg (4800×7000)"), [])
        self.assertEqual(parse_cell_dims("Aarakocra Mountaintop Village - DnD Battlemaps"), [])
        self.assertEqual(parse_cell_dims("5x5 room"), [])  # not bracketed
        self.assertEqual(parse_cell_dims(None), [])
        self.assertEqual(parse_cell_dims("[0x10]"), [])


class FitCells(unittest.TestCase):
    def test_exact(self):
        self.assertEqual(fit_cells(1680, 2380, [(24, 34)]), (24, 34, 70.0))

    def test_swapped_orientation(self):
        # "[52x24]" on a portrait image: 24 squares across, 52 down.
        self.assertEqual(fit_cells(3360, 7280, [(52, 24)]), (24, 52, 140.0))

    def test_picks_the_area_that_matches(self):
        cols, rows, cell = fit_cells(2000, 2933, [(30, 44), (26, 34)])
        self.assertEqual((cols, rows), (30, 44))
        self.assertAlmostEqual(cell, 66.66, places=1)

    def test_slightly_non_square_grid_uses_the_mean(self):
        cols, rows, cell = fit_cells(2103, 4096, [(54, 106)])
        self.assertEqual((cols, rows), (54, 106))
        self.assertAlmostEqual(cell, (2103 / 54 + 4096 / 106) / 2)

    def test_rejects_mismatch_and_tiny_cells(self):
        self.assertIsNone(fit_cells(2000, 2933, [(26, 34)]))  # crypt size on the graveyard image
        self.assertIsNone(fit_cells(1000, 1000, [(100, 100)]))  # 10 px squares
        self.assertIsNone(fit_cells(0, 1000, [(10, 10)]))
        self.assertIsNone(fit_cells(1000, 1000, []))


class GridSize(unittest.TestCase):
    def test_targets_a_normal_canvas_and_clamps(self):
        self.assertEqual(grid_size_for(54, 106), 15)
        self.assertEqual(grid_size_for(25, 40), 40)
        self.assertEqual(grid_size_for(10, 10), 50)  # slider max
        self.assertEqual(grid_size_for(400, 400), 5)  # slider min


class PlanMapGrid(unittest.TestCase):
    def test_none_without_a_stated_size(self):
        self.assertIsNone(plan_map_grid([{"width": 3220, "height": 5040, "title": "Aarakocra Village - DnD Battlemaps"}]))

    def test_stage_puts_one_square_on_grid_size_at_the_origin(self):
        plan = plan_map_grid([{"width": 3640, "height": 7000, "title": "Labyrinth of the Minotaur [26x50]"}])
        self.assertEqual(plan["grid_size"], 32)
        stage = plan["floors"][0]
        # Same aspect as the image -> contain-fit has no letterbox offset; scale = grid / cell.
        self.assertAlmostEqual(stage["fitScale"], 32 / 140, places=6)
        self.assertAlmostEqual(stage["width"], 26 * 32, places=2)
        self.assertAlmostEqual(stage["height"], 50 * 32, places=2)
        self.assertAlmostEqual(stage["width"] / stage["height"], 3640 / 7000, places=4)

    def test_variants_inherit_a_siblings_square_count(self):
        plan = plan_map_grid([
            {"width": 3640, "height": 7000, "title": "Labyrinth of the Minotaur [26x50]"},
            {"width": 3640, "height": 7000, "title": "Minotaur Labyrinth - czepeku.com"},
            {"width": 1560, "height": 3000, "title": "Minotaurs Labyrinth - Collapse"},  # same layout, smaller
            {"width": 2000, "height": 2000, "title": "Some other room"},  # different shape
        ])
        grid = plan["grid_size"]
        a, b, c, d = plan["floors"]
        self.assertEqual(a, b)
        self.assertAlmostEqual(c["width"], 26 * grid, places=2)
        self.assertAlmostEqual(c["fitScale"], grid / 60, places=6)
        self.assertIsNone(d)


if __name__ == "__main__":
    unittest.main()
