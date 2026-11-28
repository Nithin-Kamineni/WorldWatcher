"""Suggest-a-map ranking (ML3): encounter signals -> library namespaces, and the scoring.

    cd Server; .venv/Scripts/python.exe -m pytest tests/test_map_grid.py tests/test_map_suggest.py
"""
import unittest
import uuid

from app.services.map_tags import encounter_signals, flatten_signals, rank_maps, score_map

VOCAB = {
    "env": {"forest", "city", "town", "hills", "underdark", "cave", "coast", "sea", "planar", "hell", "swamp"},
    "site": {"tavern", "road", "camp", "hideout", "crypt", "throne-room", "battlefield", "dock"},
    "encounter": {"combat", "social", "exploration", "ambush"},
    "light": {"dark", "day", "night"},
    "theme": {"undead", "horror", "infernal", "goblinoid", "giant"},
}


class EncounterSignals(unittest.TestCase):
    def test_encounter_tags_translate_to_library_namespaces(self):
        wanted = encounter_signals(
            ["env:urban", "env:hill", "creature-type:fiend", "pillar:combat", "topic:encounter", "random-table"],
            vocabulary=VOCAB,
        )
        self.assertEqual(wanted["env"], {"city", "town", "hills"})
        self.assertEqual(wanted["theme"], {"infernal"})
        self.assertEqual(wanted["encounter"], {"combat"})
        self.assertNotIn("topic", wanted)

    def test_free_text_theme_name_and_location(self):
        wanted = encounter_signals(
            ["social"],
            texts=["Open Water", "Brawl at the Tavern", "Goblins on the Throne Room steps", None],
            vocabulary=VOCAB,
        )
        self.assertEqual(wanted["env"], {"sea"})
        self.assertEqual(wanted["site"], {"tavern", "throne-room"})
        self.assertEqual(wanted["theme"], {"goblinoid"})
        self.assertEqual(wanted["encounter"], {"social"})

    def test_primary_type_and_lighting(self):
        wanted = encounter_signals(primary_type="exploration", lighting="Dim light, torches", vocabulary=VOCAB)
        self.assertEqual(wanted, {"encounter": {"exploration"}, "light": {"dark"}})

    def test_vocabulary_drops_what_no_map_could_match(self):
        self.assertEqual(encounter_signals(["env:astral-sea-reef"], vocabulary=VOCAB), {})
        # Without a vocabulary everything in a suggest namespace is kept.
        self.assertEqual(encounter_signals(["env:astral-sea-reef"]), {"env": {"astral-sea-reef"}})

    def test_flatten_is_ordered_by_weight_namespace(self):
        self.assertEqual(
            flatten_signals({"light": {"night"}, "env": {"forest", "cave"}, "encounter": {"combat"}}),
            ["env:cave", "env:forest", "encounter:combat", "light:night"],
        )


class Scoring(unittest.TestCase):
    def test_place_dominates(self):
        wanted = {"env": {"forest"}, "encounter": {"combat"}, "light": {"night"}}
        place, _ = score_map(wanted, ["env:forest"])
        rest, _ = score_map(wanted, ["env:forest", "encounter:combat", "light:night"])
        self.assertEqual(place, 3.0)
        self.assertEqual(rest, 5.5)

    def test_wrong_place_scores_zero_even_with_other_matches(self):
        wanted = {"env": {"forest"}, "encounter": {"combat"}}
        self.assertEqual(score_map(wanted, ["env:desert", "encounter:combat"]), (0.0, []))

    def test_no_place_wanted_lets_other_namespaces_count(self):
        self.assertEqual(score_map({"encounter": {"social"}}, ["site:tavern", "encounter:social"]), (1.5, ["encounter:social"]))

    def test_extra_matches_in_a_namespace_add_a_fraction(self):
        wanted = {"env": {"city", "town"}}
        self.assertEqual(score_map(wanted, ["env:city", "env:town"])[0], 3.75)
        # env + site beats two env hits.
        self.assertGreater(score_map({"env": {"city", "town"}, "site": {"tavern"}}, ["env:city", "site:tavern"])[0], 3.75)


class Ranking(unittest.TestCase):
    def test_orders_by_score_then_name_and_limits(self):
        a, b, c, d = (uuid.UUID(int=i) for i in range(1, 5))
        maps = {
            a: ("Zed Forest", ["env:forest"]),
            b: ("Alpha Forest", ["env:forest"]),
            c: ("Night Forest Camp", ["env:forest", "site:camp", "light:night"]),
            d: ("Desert", ["env:desert"]),
        }
        wanted = {"env": {"forest"}, "site": {"camp"}, "light": {"night"}}
        ranked = rank_maps(wanted, maps, limit=10)
        self.assertEqual([r[0] for r in ranked], [c, b, a])
        self.assertEqual(ranked[0][2], ["env:forest", "site:camp", "light:night"])
        self.assertEqual(len(rank_maps(wanted, maps, limit=2)), 2)

    def test_nothing_wanted_ranks_nothing(self):
        self.assertEqual(rank_maps({}, {uuid.UUID(int=1): ("A", ["env:forest"])}), [])


if __name__ == "__main__":
    unittest.main()
