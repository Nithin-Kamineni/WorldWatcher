"""Register the asset bank's icons as editor stamps (Phase 8): every game-icons.net SVG fetched by
fetch_asset_bank.py becomes a searchable stamp in the editor's asset browser.

Each icon is rasterised once (resvg, a pure wheel: ``resvg-py``) to a 512 px white glyph on
transparency with a soft dark outline, so it reads on parchment and on dark ground alike and takes
a tint cleanly (white x tint = tint). Writes:

* an ``assets`` row per distinct PNG (asset_type 'editor_asset', source 'bank'), the file at
  ``<assets>/editor/bank-icons/<sha256>.png`` (git-ignored, like all editor art). Matched on sha256.
* an ``editor_assets`` row per icon: source ``bank:game-icons``, kind ``stamp``, pack
  ``game-icons``, set = the author's folder, category from name heuristics (buildings, creatures,
  weapons, ...), tags from the name, keyed on ``raw_data.bank_key`` = "game-icons/<author>/<name>".
  raw_data also carries the author, licence and credit line (CC BY 3.0 needs the credit).

The asset browser ranks ``bank:*`` after every other source (Client assets/priority.ts, and
SOURCE_RANK_SQL on the server).

Idempotent: a second run renders nothing and inserts nothing - an icon whose SVG and render
settings are unchanged keeps its image. User state (is_favorite, default_scale) is never
overwritten. ``--prune`` removes bank rows whose icon is gone from the manifest.

    Database/Maintainance/.venv/Scripts/python.exe -I Database/Maintainance/scripts/seed_asset_bank.py
        [--prune] [--dry-run] [--limit N] [--json]
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import sys
import time
from typing import Callable, Dict, Iterable, List, Optional, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)  # Database/Maintainance
REPO = os.path.dirname(os.path.dirname(ROOT))
sys.path.insert(0, HERE)
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from importer import asset_styles  # noqa: E402

MANIFEST =os.path.join(ROOT, "asset_bank", "manifest.json")
SOURCE = "bank:game-icons"
ASSET_SOURCE = "bank"
PACK = "game-icons"
ICON_DIR = "editor/bank-icons"  # relative to the assets dir
#: Bump when the look changes: every icon re-renders on the next seed.
RENDER = {"version": 1, "size": 512, "pad": 24, "outline_px": 9, "outline": "#1d1912"}
DEFAULT_SCALE = 0.28  # 512 px -> ~144 px, the median Wonderdraft symbol

# ------------------------------------------------------------------------------ heuristics

#: category -> name tokens (singular; a trailing 's' is stripped before matching, so a few entries are
#: spelled the way that leaves them: "glasse", "knive", "hexe"). A token listed twice belongs to the
#: FIRST category that lists it. Keys with a hyphen match as a substring of the slug and beat single
#: tokens. Names follow Plan/09 where they fit (furniture, containers, lighting, food, tools, effects,
#: symbols); the original ten (buildings ... signs) keep their names so existing filters still work.
CATEGORIES: Tuple[Tuple[str, Tuple[str, ...]], ...] = (
    ("buildings", ("castle", "tower", "house", "church", "temple", "fort", "fortress", "keep", "village", "hut", "tent",
                   "barn", "mill", "windmill", "lighthouse", "gate", "bridge", "ruin", "tomb", "pyramid", "arch",
                   "chapel", "cathedral", "shrine", "inn", "tavern", "palace", "mansion", "cabin", "igloo", "pagoda",
                   "dome", "colosseum", "greek", "stockade", "watchtower", "well", "dungeon", "mine",
                   "city", "town", "factory", "shop", "market", "stall", "warehouse", "monastery", "abbey",
                   "obelisk", "statue", "monument", "gravestone", "tombstone", "graveyard", "mausoleum",
                   "dam", "aqueduct", "harbor", "harbour", "dock", "pier", "wall", "door", "portcullis", "stair",
                   "building", "home", "manor", "hall", "barracks", "forge", "smithy", "school", "bank", "prison",
                   # ART7
                   "arc-triomphe", "arena", "bunker", "capitol", "coliseum", "congress", "crypt", "dolmen", "doorway",
                   "drawbridge", "shelter", "granary", "greenhouse", "hospital", "pavilion", "menhir", "moai",
                   "observatory", "oppidum", "palisade", "portculis", "office", "citadel", "rempart", "saloon",
                   "mosque", "stable", "tipi", "treehouse", "tumulus", "windpump", "silo", "refinery", "platform",
                   "rig", "garage", "gibbet", "guillotine", "pylon", "fountain", "column", "barricade", "barrier",
                   "fence", "window", "hatch", "memorial", "bust", "trench", "chimney", "elevator", "escalator",
                   "turnstile", "theater", "tribunal", "morgue", "subway", "railway", "rail-road", "road",
                   "crossroad", "level-crossing", "bus-stop", "mooring-bollard", "bollard", "ropeway", "scaffold",
                   "uluru", "sverd-i-fjell", "akhet", "djed-pillar", "pillar", "mucous-pillar", "kid-slide",
                   "carousel", "tree-swing", "minefield", "stakes", "spiked-trunk", "spiky-pit", "pit", "grave",
                   "cargo-crane", "oil-pump", "barbed-wire", "wire-fence", "red-carpet", "podium", "path-tile")),
    ("vehicles", ("ship", "boat", "cart", "wagon", "carriage", "car", "plane", "airship", "sail", "sailboat", "galleon",
                  "canoe", "raft", "submarine", "rocket", "spaceship", "train", "tank", "truck", "bicycle", "zeppelin",
                  "balloon", "drakkar", "caravel", "longship", "helicopter", "jet", "anchor",
                  # ART7
                  "aero-bike", "bike", "airplane", "ambulance", "apc", "apollo-capsule", "battleship", "biplane",
                  "bulldozer", "bus", "caravan", "chariot", "cruiser", "dreadnought", "tractor", "flatbed",
                  "forklift", "galley", "hang-glider", "fighter", "jeep", "jetpack", "scooter", "lunar-module",
                  "mars-curiosity", "mars-pathfinder", "steamer", "parachute", "shuttle", "starfighter", "bomber",
                  "steamroller", "locomotive", "van", "trireme", "unicycle", "velocipede", "carrier", "warship",
                  "ufo", "sinagot", "figurehead", "propeller", "steering-wheel", "buoy", "periscope", "deathcab",
                  "cycling", "cycle", "wheel", "tread", "paddle", "tire", "tyre", "flat-tire", "tire-tracks", "glider", "kite-plane",
                  "space-shuttle", "skateboard", "roller-skate", "skis", "snowboard")),
    ("armour", ("shield", "helmet", "helm", "armor", "armour", "gauntlet", "breastplate", "chainmail", "mail", "visor",
                "pauldron", "greave", "cuirass", "boot",
                # ART7
                "barbute", "bracer", "galea", "kevlar", "lamellar", "pickelhaube", "plastron", "pteruges", "stahlhelm",
                "shoulder-scales", "elbow-pad", "knee-pad", "metal-skirt", "shieldcomb", "vest", "heavy-collar",
                "spiked-collar", "hazmat-suit", "space-suit", "saiyan-suit")),
    ("weapons", ("sword", "axe", "bow", "arrow", "spear", "dagger", "mace", "hammer", "gun", "pistol", "rifle", "crossbow",
                 "flail", "halberd", "blade", "katana", "scimitar", "saber", "sabre", "trident", "lance", "pike", "club",
                 "whip", "sling", "shuriken", "knife", "bomb", "cannon", "grenade", "musket", "revolver", "scythe",
                 "sickle", "glaive", "rapier", "claymore", "javelin", "quiver", "catapult", "trebuchet", "ballista",
                 # ART7
                 "thompson-m1928", "spike", "unstable-projectile", "projectile", "ak47", "ak47u", "autogun", "bayonet", "blaster", "blunderbuss", "bo", "bola", "bolas", "boomerang",
                 "knuckle", "broadsword", "bullet", "c96", "caltrop", "chaingun", "chakram", "colt-m1911", "cz-skorpion",
                 "dart", "dynamite", "famas", "flamethrower", "flamer", "fn-fal", "gladius", "glock", "hatchet",
                 "kusarigama", "lee-enfield", "luger", "mac-10", "machete", "minigun", "missile", "molotov", "mp-40",
                 "mp5", "mp5k", "nunchaku", "p90", "panzerfaust", "sai", "shotgun", "slingshot", "spectre-m4",
                 "steyr-aug", "stiletto", "switchblade", "tec-9", "thompson-m1", "tomahawk", "torpedo", "uzi",
                 "walther-ppk", "war-pick", "warhammer", "scabbard", "arrowhead", "detonator", "mortar", "siege-ram",
                 "baton", "mass-driver", "turret", "spiral-hilt", "hilt", "harpoon", "lasso", "silex", "spikeball",
                 "spiked-ball", "mantrap", "tripwire", "drop-weapon", "switch-weapon", "explosive-materials",
                 "nuclear-waste", "poison-gas", "throwing-ball", "squib", "slipknot", "pick-of-destiny", "flail", "ninja-star", "carpet-bombing", "bombing-run", "bombing")),
    ("creatures", ("dragon", "wolf", "monster", "beast", "bird", "fish", "horse", "spider", "snake", "bear", "cat", "dog",
                   "demon", "ghost", "goblin", "orc", "troll", "griffin", "gryphon", "unicorn", "kraken", "octopus",
                   "squid", "whale", "shark", "eagle", "raven", "crow", "owl", "bat", "rat", "mouse", "lion", "tiger",
                   "boar", "pig", "cow", "bull", "goat", "sheep", "deer", "stag", "fox", "rabbit", "frog", "toad",
                   "turtle", "tortoise", "crab", "lizard", "scorpion", "insect", "bug", "beetle", "ant", "bee",
                   "wasp", "butterfly", "moth", "worm", "serpent", "hydra", "wyvern", "basilisk", "cyclops", "giant",
                   "ogre", "minotaur", "centaur", "mermaid", "harpy", "phoenix", "pegasus", "chimera", "zombie",
                   "skeleton", "vampire", "werewolf", "mummy", "lich", "imp", "elemental", "golem", "slime", "ooze",
                   "tentacle", "claw", "fang", "paw", "hoof", "dinosaur", "elephant", "monkey", "ape", "gorilla",
                   "camel", "chicken", "rooster", "duck", "swan", "parrot", "penguin", "dolphin", "seal", "jellyfish",
                   "snail", "slug", "mosquito", "fly", "dragonfly", "griffon", "behemoth", "leviathan", "wyrm",
                   # ART7
                   "alligator", "ammonite", "anteater", "archaeopteryx", "armadillo", "axolotl", "badger", "beaver",
                   "bison", "goose", "capybara", "caterpillar", "centipede", "clownfish", "cobra", "dimetrodon",
                   "diplodocus", "direwolf", "dodo", "donkey", "dove", "earwig", "eel", "finch", "flamingo", "flatfish",
                   "hound", "gecko", "hedgehog", "helicoprion", "heron", "hummingbird", "ibis", "kangaroo", "koala",
                   "ladybug", "lamprey", "maggot", "mammoth", "manta", "mite", "mole", "ostrich", "panda", "pangolin",
                   "parasaurolophus", "pelican", "piranha", "plesiosaurus", "porcupine", "porcupinefish", "mantis",
                   "pterodactylus", "rattlesnake", "reptile", "salamander", "salmon", "seagull", "seahorse", "stork",
                   "shrimp", "sloth", "sparrow", "squirrel", "stegosaurus", "swallow", "tadpole", "tapir", "toucan",
                   "trilobite", "trout", "velociraptor", "vulture", "mussel", "oyster", "scallop", "sasquatch", "djinn",
                   "ifrit", "oni", "fomorian", "gargoyle", "creature", "daemon", "minion", "cyclop", "lizardman",
                   "troglodyte", "shambling-mound", "spectre", "octoman", "ophanim", "feline", "carnivore", "cub",
                   "ram", "udder", "snout", "tusk", "animal", "metroid", "staryu", "beholder", "behold", "fluffy-wing",
                   "carrion", "mounted", "pony", "infested-mass", "fleshy-mass", "wing", "tail", "beak", "eyestalk",
                   "dorsal-scales", "croc-jaws", "jaws", "web-spit", "cobweb", "spawn-node", "hive-mind", "overmind",
                   "nodular", "parmecia", "virus", "antibody", "embryo", "fetus", "new-born", "tumor", "gooey-daemon",
                   "horned-reptile", "chupacabra", "eating-pelican", "lucky-fisherman", "ceiling-barnacle", "barnacle", "ermine", "cigale", "tentacurl", "alien", "aquarium", "siren", "swallower")),
    ("people", ("person", "man", "woman", "king", "queen", "prince", "princess", "knight", "wizard", "witch", "mage",
                "warrior", "soldier", "archer", "monk", "priest", "nun", "pirate", "ninja", "samurai", "viking",
                "barbarian", "thief", "rogue", "assassin", "bard", "druid", "paladin", "ranger", "cleric", "merchant",
                "farmer", "peasant", "guard", "elf", "dwarf", "gnome", "halfling", "hobbit", "face", "head", "mask",
                "hood", "crowd", "family", "child", "baby", "player", "character", "hero", "sorcerer", "necromancer",
                "jester", "executioner", "cowboy", "hand", "fist", "eye", "skull", "heart", "brain", "foot", "leg",
                # ART7
                "abbot", "bandit", "blacksmith", "bowman", "brute", "caesar", "caveman", "chef", "cleopatra", "clown",
                "convict", "cook", "corporal", "cultist", "fencer", "reaper", "grim-reaper", "figure", "juggler",
                "luchador", "scientist", "master-of-arms", "miner", "nefertiti", "pharoah", "pianist", "pikeman",
                "prisoner", "robber", "ringmaster", "sergeant", "sherlock-holmes", "spartan", "spy", "swordman",
                "swordwoman", "teacher", "philosopher", "female", "male", "lover", "contortionist", "acrobatic",
                "cavalry", "beard", "mustache", "lips", "lip", "eyelashe", "nose", "tongue", "tooth", "teeth", "mouth",
                "ear", "body", "torso", "bicep", "arm", "elbow", "knee", "finger", "fingernail", "footprint",
                "footstep", "barefoot", "profile", "portrait", "scarecrow", "nurse", "surfer", "skier", "scout", "walking-scout", "lost-limb", "one-eyed", "conqueror", "tinker", "fat", "cowled",
                "medallist", "graduate", "public-speaker", "speaker-man", "minions", "team", "friends", "three-friends",
                "squad", "army", "troops", "confrontation", "duel", "conversation", "discussion", "talk", "shouting",
                "screaming", "kneeling", "meditation", "prayer", "walk", "run", "sprint", "hiking", "jump", "jump-across",
                "fall-down", "falling", "crawling", "pointing", "shrug", "high-five", "slap", "punch", "kick",
                "high-kick", "headshot", "decapitation", "amputation", "achilles-heel", "back-pain", "heartburn",
                "bad-breath", "vomiting", "drowning", "sleepy", "delighted", "cheerful", "surprised", "smitten",
                "despair", "gaze", "look-at", "liver", "lung", "kidney", "stomach", "bowel", "ribcage", "jawbone",
                "spinal-coil", "frontal-lobe", "anatomy", "internal-organ", "eyeball", "iris", "hair", "muscle",
                "muscular-torso", "forearm", "incisor", "front-teeth", "fingers-crossed", "thumb", "handcuffed",
                "imprisoned", "arrest", "martyr", "caped", "cloaked-figure", "hooded-figure", "frankenstein",
                "venus-of-willendorf", "discobolus", "philosopher-bust", "egyptian-walk", "egyptian-profile",
                "mighty-boosh", "van-damme-split", "william-tell", "icarus", "plague-doctor", "voodoo-doll",
                "puppet", "matryoshka", "chalk-outline", "inner-self", "self-love", "split-body", "body-swapping",
                "two-shadows", "shadow-follower", "pierced-body", "frozen-body", "half-body", "half-dead",
                "human-cannonball", "human-ear", "tear-tracks", "gluttonous-smile", "sharp-smile", "sharp-lips")),
    ("nature", ("tree", "forest", "leaf", "flower", "mountain", "rock", "stone", "volcano", "wave", "water", "sun", "moon",
                "star", "cloud", "fire", "flame", "mushroom", "plant", "grass", "palm", "cactus", "island", "river",
                "lake", "sea", "ocean", "rain", "snow", "lightning", "storm", "tornado", "wind", "earth", "planet",
                "desert", "swamp", "jungle", "oak", "pine", "rose", "vine", "root", "seed",
                "herb", "lotus", "clover", "bush", "log", "crystal", "ice", "glacier", "hill",
                "canyon", "cliff", "cave", "waterfall", "geyser", "comet", "meteor", "rainbow", "sunrise", "sunset", "night",
                "tide", "coral", "shell", "feather", "egg", "bone", "acorn",
                # ART7
                "agave", "algae", "asteroid", "bamboo", "baobab", "beanstalk", "beech", "boulder", "bud", "caldera",
                "crag", "daisy", "wood", "dew", "eclipse", "fern", "flax", "flood", "fog", "fossil", "fuji", "galaxy",
                "hemp", "horizon", "iceberg", "icicle", "jasmine", "jupiter", "lava", "lily", "mountaintop", "oasis",
                "peak", "poppy", "quicksand", "raining", "reed", "sandstorm", "seedling", "snowflake", "snowing",
                "sprout", "stalactite", "stalagtite", "stump", "summit", "sunbeam", "sunflower", "tumbleweed",
                "twister", "valley", "flytrap", "whirlwind", "wildfire", "mars", "solar-system", "pollen", "nectar",
                "hive", "beehive", "honeycomb", "mineral", "ore", "coal", "field", "campfire", "pyre", "brasero",
                "ember", "dead-wood", "leave", "shamrock", "trefoil-lily", "cantua", "beanstalk", "samara", "growth",
                "fruiting", "evil-bud", "spiral-bloom", "bloom", "thorn", "thorn-helix", "nebula", "orbit", "orbital",
                "sky", "dusk", "dawn", "weather", "heat-haze", "steam", "mud", "sand", "dune", "pebble", "gravel",
                "frozen-block", "frostfire", "fireflake", "flake", "ice-cube", "iceland-moss", "seaweed", "kelp", "h2o", "hole", "stream", "snowman", "ecology", "new-shoot", "shoot", "gravitation", "charcoal", "thrown-charcoal")),
    ("magic", ("spell", "rune", "magic", "orb", "aura", "portal", "pentagram", "wand", "staff", "crystal-ball", "potion",
               "elixir", "cauldron", "tome", "grimoire", "sigil", "glyph", "enchant", "curse", "summon", "spark",
               "beam", "vortex", "lightning-trio", "magic-swirl", "fairy", "angel", "halo", "ankh", "totem", "idol",
               "relic", "artifact", "holy", "unholy", "divine", "arcane", "mystic", "occult", "eldritch", "rift",
               # ART7 (alchemy glass lives here: a flask on a fantasy map is a potion)
               "apothecary", "aspergillum", "crystalize", "dream-catcher", "enlightenment", "fireball", "haunting",
               "hexe", "invisible", "levitation", "magick", "miracle", "pentacle", "regeneration", "soul",
               "telefrag", "telepathy", "teleport", "voodoo", "holosphere", "triorb", "drink-me", "flask", "vial",
               "erlenmeyer", "test-tube", "tube", "phial", "mortar-pestle", "pestle-mortar", "incense", "sands-of-time",
               "witchcraft", "spellbook", "scrying", "sanctuary", "ritual", "stigmata", "transfuse", "life-tap",
               "marrow-drain", "daemon-pull", "shadow-grasp", "bottled-shadow", "bottled-bolt", "elysium-shade",
               "gift-of-knowledge", "classical-knowledge", "wisdom", "energise", "extra-lucid", "extra-vision",
               "awareness", "transform", "morph", "invisibility", "possession", "resonance", "mind", "brainstorm",
               "psychic", "death-note", "soul-vessel", "sparkle", "cornucopia", "slumbering-sanctuary")),
    ("food", ("food", "bread", "meat", "cheese", "wine", "beer", "apple", "grapes", "grape", "fruit", "berry", "pumpkin",
              "carrot", "wheat", "corn",
              # ART7
              "banana", "bacon", "almond", "artichoke", "asparagus", "aubergine", "avocado", "barbecue", "beet",
              "blackcurrant", "bok-choy", "booze", "broccoli", "butter", "toast", "cabbage", "cake", "candy",
              "carambola", "charcuterie", "cherry", "chili", "chocolate", "coconut", "coffee", "cookie", "cupcake",
              "croissant", "dango", "donut", "kebab", "doner", "dough", "dumpling", "elderberry", "flour", "fries",
              "garlic", "grain", "ham", "hamburger", "honey", "hop", "meal", "jelly", "ketchup", "leek", "lemon",
              "marshmallow", "milk", "nacho", "noodle", "oat", "olive", "onigori", "orange", "pea", "peach", "peanut",
              "pear", "pickle", "pie", "pimiento", "pineapple", "pizza", "plum", "popcorn", "potato", "pretzel",
              "raddish", "radish", "raspberry", "rice", "salt", "sandwich", "sausage", "sesame", "spice", "steak",
              "strawberry", "sugar", "sushi", "taco", "tangerine", "tomato", "watermelon", "sweet", "martini",
              "champagne", "soda", "boba", "melon", "eating", "drinking", "drink", "lollipop", "bean", "chanterelle",
              "cherrie", "fruits", "veg", "vegetable", "onion", "mushroom-food", "cake-slice", "pizza-slice",
              "pie-slice", "ham-shank", "egg-fried", "egg-food", "fish-cooked", "fishbone", "bao", "cigale-food",
              "mouth-watering", "hot-meal", "fast-noodles", "teapot-leaves", "coffee-beans", "jelly-beans",
              "candy-canes", "sugar-cane", "nectarine", "lime", "fig", "date", "cooking", "kitchen", "grain-bundle",
              "round-straw-bale", "straw", "bale", "dripping-honey", "honey-jar", "artificial-hive")),
    ("music", ("drum", "lute", "harp", "flute",
               # ART7
               "accordion", "bagpipe", "banjo", "bassoon", "bugle", "carillon", "carnyx", "clarinet", "djembe",
               "f-clef", "g-clef", "clef", "gong", "piano", "guitar", "lyre", "maraca", "metronome", "musical",
               "ocarina", "otamatone", "quaver", "saxophone", "tambourine", "trombone", "trumpet", "tuba", "viola",
               "violin", "vuvuzela", "xylophone", "windchime", "sing", "tune", "song", "anthem", "zigzag-tune",
               "tune-pitch", "love-song", "musical-keyboard", "yunluo", "cymbal", "bell-music")),
    ("games", ("dice", "card", "chess",
               # ART7
               "ace", "backgammon", "basketball", "beach-ball", "blackball", "bowling", "d10", "d12", "d20", "d4", "d6",
               "d8", "domino", "eight-ball", "frisbee", "golf", "hockey", "jigsaw", "kite", "marble", "meeple", "pinball",
               "pinata", "puzzle", "rugby", "ski", "slalom", "snitch", "soccer", "spinning-top", "surf", "tennis",
               "tic-tac-toe", "token", "toy", "volleyball", "tarot", "cootie-catcher", "coinflip", "slot-machine",
               "game", "gamepad", "joystick", "console-controller", "retro-controller", "game-console", "champion",
               "finish-line", "goal-keeper", "weight-lifting", "shuttlecock", "footy-field", "american-football",
               "cricket", "leapfrog", "cartwheel", "skateboarding", "swimfin", "snorkel", "pool-dive", "dig-dug",
               "bullet-bill", "thwomp", "pokecog", "companion-cube", "morph-ball", "conway-life", "empty-chessboard",
               "chessboard", "pawn", "rook", "bishop", "checker", "maze", "labyrinth", "kaleidoscope", "magick-trick",
               "juggling", "tightrope", "rubik", "cube", "cubes", "triforce", "klingon", "james-bond", "jigsaw-piece",
               "boulder-dash", "bowling-alley", "tennis-court", "soccer-field", "spearfishing", "fishing-pole",
               "tetris", "i-brick", "automatic-sas", "cubeforce", "suits", "j-brick", "l-brick", "o-brick", "s-brick", "t-brick", "z-brick", "sport",
               "medal", "trophy", "rank", "ball")),
    ("tech", ("3d-glasses", "aerial-signal", "android", "artificial-intelligence", "atom", "audio-cassette", "cassette",
              "battery", "batterie", "boombox", "calculator", "camera", "cctv", "circuitry", "compact-disc", "computer",
              "computing", "cpu", "database", "defibrilate", "drone", "earbud", "electric", "electrical", "film",
              "firewall", "gps", "headphone", "jack-plug", "keyboard", "kindle", "laptop", "laser", "led", "magnet",
              "mech", "megabot", "microchip", "microphone", "microscope", "molecule", "nano-bot", "network", "nuclear",
              "pc", "phone", "plug", "power", "processor", "radar", "reactor", "robot", "rss", "server", "smartphone",
              "socket", "solar-power", "speaker", "tablet-pc", "tesla", "tv", "ultrasound", "satellite", "spoutnik", "vhs", "video", "vr-headset",
              "walkie-talkie", "wifi", "cryo-chamber", "turbine", "dna", "dna1", "dna2", "clapperboard", "projector",
              "megaphone", "radio", "satellite-communication", "radiation", "radiations", "fission", "atomic",
              "tracked-robot", "vintage-robot", "mono-wheel-robot", "missile-mech", "battle-mech", "life-support",
              "incubator", "generator", "gas-pump", "gas-stove", "oil-can", "vending-machine", "washing-machine",
              "vacuum-cleaner", "floor-polisher", "fridge", "toaster", "blender", "pressure-cooker", "rice-cooker",
              "sewing-machine", "cooler", "pocket-radio", "rotary-phone", "candlestick-phone", "old-microphone",
              "photo-camera", "video-camera", "film-projector", "film-spool", "film-strip", "light-projector",
              "screen", "monitor", "remote", "tv-remote", "click", "digital-trace", "encrypted-channel", "mesh-network",
              "wireframe-globe", "materials-science", "matter-states", "gyroscope", "speedometer", "thermometer",
              "medical-thermometer", "movement-sensor", "metal-detector", "electrical-resistance", "electrical-socket",
              "laser-turret", "tesla-turret", "walking-turret", "defense-satellite", "delivery-drone", "spawn-node",
              "artificial", "cyborg", "computer-fan", "handheld-fan", "chip", "coil", "wire-coil", "unplugged",
              "steampunk-goggles", "mad-scientist-lab", "infrared", "telescope-radio", "radar-dish", "radar-sweep",
              "jetpack-tech", "space", "interstellar-path", "apollo", "spaceship", "starship")),
    ("tools", ("anvil", "pickaxe", "shovel", "spade", "tool", "wrench", "saw", "nail", "needle", "thread",
               # ART7
               "alligator-clip", "auto-repair", "box-cutter", "circular-sawblade", "sawblade", "crafting", "bellow", "bolt-cutter", "broom", "chisel", "clamp", "crowbar", "drill",
               "eyedropper", "froe", "gardening-shears", "gear", "cog", "lockpick", "measure-tape", "spanner",
               "paint-brush", "brush", "paint-roller", "palette", "pencil", "pen", "fountain-pen", "pincer",
               "pitchfork", "plow", "plunger", "rake", "razor", "scissor", "screwdriver", "screw", "shear",
               "soldering-iron", "stapler", "toolbox", "trowel", "wheelbarrow", "watering-can", "logging", "mining",
               "lever", "pulley", "funnel", "nut", "spring", "valve", "carabiner", "highlighter", "easel", "stamper",
               "tire-iron", "crane", "dig-hole", "hoe", "mallet", "toy-mallet", "triple-plier", "plier", "cleaver",
               "chainsaw", "hacksaw", "axe-tool", "pestle", "ruler", "pencil-ruler", "compass-tool", "abacus",
               "dough-roller", "rolling-pin", "spinning-wheel", "loom", "sewing-string", "clothespin", "hanger",
               "clockwork", "mechanical-arm", "robot-grab", "grapple", "grappling-hook", "stick-splitting",
               "wood-stick", "stick", "stake", "manual-juicer", "juicer", "pizza-cutter", "corkscrew", "ladle",
               "whisk", "wok", "saucepan", "chopstick", "kitchen-knive", "knive", "salt-shaker", "kitchen-scale",
               "kitchen-tap", "tap", "gavel", "banging-gavel", "fishing", "fishing-hook", "hook")),
    ("furniture", ("throne", "chair", "table", "bed",
                   # ART7
                   "armchair", "bar-stool", "stool", "bathtub", "bench", "bookshelf", "desk", "fireplace", "locker",
                   "pillow", "sink", "sofa", "shower", "toilet", "wardrobe", "cupboard", "dresser", "furnace",
                   "stove", "oven", "cabinet", "shelf", "bookcase", "couch", "hammock", "cradle", "crib", "rug",
                   "carpet", "curtain", "theater-curtains", "blanket", "mattress", "cushion", "clothesline",
                   "washing-line", "bunk")),
    ("clothing", ("cloak", "robe", "hat", "glove", "belt", "shirt", "dress", "shoe", "tunic",
                  # ART7
                  "trouser", "skirt", "sock", "sandal", "slipper", "kimono", "jacket", "cape", "bandana", "fedora",
                  "sombrero", "fez", "turban", "poncho", "hoodie", "corset", "underwear", "short", "toga", "roman-toga",
                  "cap", "beanie", "propeller-beanie", "ushanka", "top", "sleeveless-top", "clog", "tie", "flip-flop",
                  "high-heel", "war-bonnet", "loincloth", "domino-mask", "scarf", "balaclava", "blindfold", "eyepatch", "pants", "armored-pants", "jersey", "basketball-jersey", "clothe", "clothes", "wooden-clogs",
                  "headband", "chef-toque", "toque", "dunce-cap", "graduate-cap", "phrygian-cap", "billed-cap",
                  "bunny-slippers", "lab-coat", "coat", "life-jacket", "apron", "wig", "veil", "bonnet", "crown-hat",
                  "spectacles", "glasse", "sunglasses", "lorgnette", "spectacle-lenses", "prank-glasses",
                  "protection-glasses", "earring", "drop-earrings", "pearl-earring", "torc", "bracer-cloth",
                  "lipstick", "wooden-pegleg", "pegleg", "zipper", "button-sew", "cufflink")),
    ("containers", ("chest", "barrel", "crate", "box", "sack", "bag", "bucket", "basket", "pouch", "backpack",
                    # ART7
                    "jar", "urn", "vase", "amphora", "bottle", "oil-drum", "knapsack", "bindle", "suitcase", "rolling-suitcase",
                    "briefcase", "jerrycan", "can", "strongbox", "coffin", "sarcophagus", "cannister", "canister",
                    "purse", "wallet", "trash-can", "mailbox", "waterskin", "jug", "bowl", "cup-container", "keg",
                    "cask", "tub", "carton", "milk-carton", "soda-can", "egyptian-urns", "column-vase",
                    "porcelain-vase", "covered-jar", "cloth-jar", "mason-jar", "honeypot", "cornucopia-container",
                    "stockpile", "pile", "brick-pile", "coal-pile", "wood-pile", "packed-planks", "cargo",
                    "lockers", "teapot", "pot")),
    ("lighting", ("lantern", "torch", "candle", "lamp",
                  # ART7
                  "candelabra", "lit-candelabra", "unlit-candelabra", "candlestick", "bulb", "light-bulb", "flashlight",
                  "street-light", "street-lights", "ceiling-light", "fog-light", "candlebright", "chandelier",
                  "sconce", "lightbulb", "brazier", "lighter", "match-tip", "matchbox", "match")),
    ("items", ("scroll", "book", "coin", "key", "ring", "crown", "gem", "jewel", "diamond", "map",
               "compass", "cup", "goblet", "chalice", "flag", "banner",
               "rope", "chain", "lock", "hourglass", "clock", "bell", "horn",
               "pipe", "letter", "envelope", "quill", "ink", "paper",
               "money", "gold", "treasure", "amulet", "necklace", "bracelet",
               "pendant", "tiara", "mirror", "telescope", "spyglass", "magnifying-glass",
               "mug", "pan", "plate", "fork", "spoon",
               "ladder", "trap", "cage", "net", "tent-pole",
               # ART7
               "amethyst", "emerald", "topaz", "saphir", "sapphire", "ruby", "pearl", "astrolabe", "atlas",
               "banknote", "cash", "currency", "rupee", "contract", "diploma", "file", "folder", "full-folder",
               "open-folder", "newspaper", "notebook", "papyrus", "passport", "ticket", "boarding-pass", "subway-pass",
               "wax-tablet", "tablet", "broken-tablet", "calendar", "sundial", "pocket-watch", "stopwatch", "watch",
               "timer", "heavy-timer", "sextant", "orrery", "binocular", "monocle", "perfume", "fragrance",
               "delicate-perfume", "comb", "soap", "liquid-soap", "towel", "umbrella", "fan", "keyring", "padlock",
               "dial-padlock", "plain-padlock", "handcuff", "manacle", "shackle", "knot", "bowen-knot",
               "headband-knot", "whistle", "bandage", "sticking-plaster", "pill", "syringe", "medicine",
               "first-aid", "medical", "stethoscope", "scalpel", "health-capsule", "capsule", "remedy", "present",
               "gift", "cigar", "cigarette", "horseshoe", "saddle", "yarn", "wool", "cloth", "rolled-cloth",
               "plank", "brick", "clay-brick", "material", "materials", "price-tag", "wanted-reward", "poster",
               "price", "barbed-coil", "bookmark", "archive", "register", "checklist", "diary", "journal",
               "dream", "portrait-frame", "painting", "mona-lisa", "wood-frame", "stick-frame", "frame", "token-coin",
               "coins", "fleece", "feather-quill", "inkwell", "pocket", "keychain", "toothbrush", "shaving",
               "bandage-roll", "medical-pack", "medical-drip", "medicine-pills", "pill-drop", "first-aid-kit",
               "health", "healing", "life-buoy", "periscope-item", "mooring", "caged-ball", "ribbon", "broken-ribbon",
               "sausages-ribbon", "laurels", "laurel", "trophy-cup", "dreamcatcher", "beads", "prayer-beads",
               "charm", "talisman", "puzzle-box", "broken-pottery", "painted-pottery", "pottery", "porcelain",
               "glass", "cracked-glass", "glass-celebration", "party-popper", "champagne-cork", "cork",
               "matryoshka-dolls", "doll", "teddy", "rattle", "inflatable", "oil", "waste", "trash",
               "aerosol", "spray", "powder", "soap-experiment", "weight", "scale", "weight-scale", "metal-scales",
               "balance", "radial-balance", "metal-bar", "metal-disc", "gold-bar", "ingot", "bar", "disc",
               "cracked-disc", "foamy-disc", "sprout-disc", "carpet-roll", "parcel", "package", "stork-delivery",
               "delivery", "credits", "cash-register", "receipt", "deed", "seal-wax", "chess-piece", "statuette",
               "stethoscope-item", "test", "level-meter", "measuring", "beacon", "pearls", "mineral-pearls",
               "kaleidoscope-pearls", "oyster-pearl", "nugget", "ore-gold", "bandaged", "prism", "alarm", "ringing-alarm", "scepter", "winged-scepter", "crook", "shepherds-crook", "windsock", "round-knob", "knob", "pendulum")),
    ("effects", ("blast", "explosion", "burst", "impact", "splash", "spatter", "splurt", "slash", "shatter", "crack",
                 "implosion", "ricochet", "sonic", "smoke", "bubble", "blob", "goo", "gloop", "drop", "droplet",
                 "ripple", "flare", "ray", "whirl", "spiral", "swirl", "burn", "burning", "wound", "blood", "acid",
                 "gas", "pulse", "static", "shockwave", "strike", "stomp", "crush", "smash", "backstab", "dodge",
                 "dodging", "evasion", "avoidance", "thrust", "riposte", "pounce", "trample", "grab", "snatch",
                 "lunge", "parry", "bite", "neck-bite", "scratch", "triple-scratches", "claw-marks", "shot", "gunshot",
                 "bullet-impacts", "screen-impact", "impact-point", "sideswipe", "strafe", "whiplash", "knockout",
                 "uppercut", "overkill", "telefrag-effect", "fall", "heavy-fall", "quake", "quake-stomp", "tremor",
                 "earthquake", "shake", "vibrating", "echo", "echo-ripples", "boom", "sonic-boom", "sonic-shout",
                 "sonic-screech", "shout", "scream", "tear", "tearing", "rip", "edge-crack", "spill", "leak", "splatter",
                 "dripping", "drip", "ooze-effect", "slime-effect", "goo-explosion", "goo-spurt", "spurt", "fizz",
                 "fizzing", "foam", "froth", "steam-blast", "plasma-bolt", "plasma", "bolt", "arcing-bolt",
                 "hypersonic-bolt", "chemical-bolt", "laser-blast", "laser-burst", "laserburn", "laser-precision",
                 "energy", "energy-breath", "rolling-energy", "power-burst", "afterburn", "flaming-sheet", "fireflake-fx",
                 "frost", "freeze", "frozen", "melting", "melting-metal", "sparks", "sparkler", "glow", "ball-glow",
                 "shine", "shiny", "radiance", "rays", "expanded-rays", "orbital-rays", "explosion-rays", "sunburst",
                 "halo-effect", "poison", "poison-cloud", "toxic", "venom", "disintegrate", "dissolve", "decay",
                 "bleeding", "bleed", "scar", "bruise", "cut", "stab", "stabbed", "pierced", "impale", "gore",
                 "fire-ring", "flame-spin", "spin", "spinning", "twirl", "coiling-curl", "curl", "vibrating-ball",
                 "crumbling-ball", "rolling", "bounce", "bouncing", "ricochet-shot", "trail", "streak", "zigzag",
                 "air-zigzag", "crossed-air-flows", "air-flow", "wind-slap", "tornado-effect", "vortex-effect",
                 "beam-effect", "lightning-effect", "electric-whip", "shock", "zap", "thunder", "thunder-struck",
                 "thunderball", "crowned-explosion", "corner-explosion", "bright-explosion", "spiky-explosion",
                 "cogsplosion", "eruption", "detonation", "blast-wave", "nova", "supernova", "fission-effect",
                 "fireworks", "firework", "confetti", "sparkles-fx", "smoke-bomb", "dust", "pollen-dust", "dust-cloud",
                 "sandstorm-fx", "haze", "mist", "shadow", "darkness", "gloom", "blight", "rot", "infection",
                 "contagion", "plague", "disease", "sick", "sickness", "nausea", "dizzy", "stun", "stunned", "daze",
                 "confusion", "fear", "terror", "dread", "panic", "rage", "enrage", "fury", "berserk", "frenzy",
                 "paranoia", "charm-effect", "love", "hate", "anger", "sorrow", "grief", "sad",
                 "happy", "joy", "passion", "burning-passion", "cherish", "temptation", "sensuousness", "desire",
                 "lust", "gluttony", "greed", "envy", "pride", "sloth-sin", "wrath", "vice", "sin", "slashe", "crossed-slashes", "injury", "internal-injury", "arson", "pyromaniac", "splinter", "fluid", "vile-fluid", "overdose", "turd", "pummeled", "trigger-hurt", "hurt", "hot-surface", "death-zone", "death-juice", "explosive-meeting", "demolish", "groundbreaker")),
    ("symbols", ("symbol", "emblem", "insignia", "crest", "cross",
                 # ART7: zodiac, heraldry, faiths, countries (sub:zodiac / sub:country, see SUB_ALIASES)
                 "aquarius", "aries", "cancer", "capricorn", "gemini", "leo", "libra", "pisces", "sagittarius", "scorpio",
                 "taurus", "virgo", "ophiuchus", "ursa-major", "zodiac", "crucifix", "caduceus", "djed", "dwennimmen",
                 "fleur-de-lys", "fleur-de-lis", "freemasonry", "heptagram", "hieroglyph", "infinity", "lambda", "omega",
                 "ouroboros", "peace", "peace-dove", "freedom-dove", "rod-of-asclepius", "rub-el-hizb", "trinacria",
                 "triquetra", "triskelion", "trefoil", "yin-yang", "triple-yin", "yin", "balkenkreuz", "anarchy",
                 "phrygian", "recycle", "coa-de-jima", "cuauhtli", "anubis", "bastet", "horus", "ra", "osiris",
                 "egyptian-sphinx", "sphinx", "eye-of-horus", "hamsa", "mandala", "celtic", "knotwork", "heraldry",
                 "coat-of-arms", "union-jack", "calavera", "wingfoot", "air-force", "hell-crosses", "flag-country", "sun-symbol", "moon-symbol", "pentacle-symbol",
                 "hexagram", "star-of-david", "crescent", "concentric-crescents", "electrical-crescent", "swastika",
                 "trefoil-symbol", "moebius", "moebius-trefoil", "fluffy-trefoil", "heavy-thorny-triskelion",
                 "light-thorny-triskelion", "infinity-symbol", "over-infinity", "omega-symbol", "shiny-omega",
                 "duality", "unity", "all-for-one", "dwennimmen-symbol", "nested-eclipses", "spiky-eclipse",
                 "africa", "algeria", "angola", "antarctica", "australia", "belgium", "bolivia", "brazil", "bulgaria",
                 "cambodia", "colombia", "corsica", "egypt", "france", "guatemala", "hungary", "iceland", "iraq", "italia",
                 "italy", "japan", "kenya", "latvia", "libya", "mexico", "moldova", "mongolia", "nigeria", "paraguay",
                 "peru", "poland", "portugal", "america", "korea", "spain", "lanka", "switzerland", "tanzania", "texas",
                 "tunisia", "uruguay", "venezuela", "england", "scotland", "ireland", "germany", "russia", "china",
                 "india", "canada", "usa", "greece", "turkey", "chile", "argentina", "cuba", "world", "globe", "earth-map")),
    ("signs", ("sign", "signpost", "arrow-sign", "checkpoint", "skull-crossed-bones", "biohazard", "radioactive", "danger",
               "warning", "target", "crosshair", "position", "marker", "pin", "pennant", "plus",
               "minus", "check", "question", "exclamation", "info", "number", "badge",
               "seal", "stamp", "mark", "circle", "square", "triangle", "hexagon", "pentagon",
               # ART7: UI-ish glyphs and wayfinding
               "button", "cancel", "confirmed", "help", "halt", "interdiction", "level", "upgrade", "downgrade", "save",
               "share", "select", "settings", "settings-knobs", "resize", "sound-on", "sound-off", "mute", "speaker-off",
               "network-bars", "traffic-cone", "traffic-lights", "traffic", "histogram", "pie-chart", "chart",
               "diagram", "organigram", "toggles", "toggle", "flip", "horizontal-flip", "vertical-flip", "rotation",
               "clockwise-rotation", "anticlockwise-rotation", "thumb-up", "thumb-down", "increase", "decrease",
               "hamburger-menu", "menu", "play-button", "pause-button", "next-button", "previous-button",
               "power-button", "fast-forward-button", "fast-backward-button", "bullseye", "reticule", "targeting",
               "targeted", "on-sight", "aim", "chat-bubble", "thought-bubble", "speech", "idea", "think",
               "load", "backup", "progression", "profit", "expense", "expand", "expander", "move",
               "multi-directions", "direction", "back-forth", "divert", "detour", "divergence", "join", "split",
               "path-distance", "distance", "duration", "time", "time-synchronization", "backward-time",
               "extra-time", "solar-time", "attack-gauge", "gauge", "meter", "life-bar", "bar-chart", "graph",
               "stats", "skills", "skill", "rank-1", "rank-2", "rank-3", "private-first-class", "private",
               "sergeant-rank", "chevron", "stripes", "insignia-rank", "achievement", "credits", "vote", "ballot",
               "sight-disabled", "hearing-disabled", "disabled", "silence", "silenced", "nothing-to-say",
               "no", "forbidden", "stop", "crime-scene-tape", "tape", "minefield-sign", "level-four", "level-three",
               "level-two", "level-one", "usable", "unlocking", "locked", "unlocked", "padlock-open", "open-sign",
               "cycle-arrows", "arrowed", "pointer", "cursor", "click-sign", "wifi-signal", "signal",
               "distress-signal", "aerial", "help-sign", "sos", "pin-marker", "position-marker", "encirclement",
               "annexation", "occupy", "revolt", "uprising", "truce", "trade", "convince", "liar", "injustice",
               "oppression", "inauguration", "coronation", "congress-vote", "relationship-bounds", "team-upgrade",
               "team-downgrade", "team-idea", "rally-the-troops", "upgrade-arrow", "anticlockwise", "clockwise",
               "turns", "turn", "loop", "repeat", "shuffle", "swap")),
)
_TOKEN_TO_CATEGORY: Dict[str, str] = {}
for _cat, _words in CATEGORIES:
    for _w in _words:
        _TOKEN_TO_CATEGORY.setdefault(_w, _cat)
_MULTI_WORD_KEYS: Tuple[Tuple[str, str], ...] = tuple((c, w) for c, ws in CATEGORIES for w in ws if "-" in w)
FALLBACK_CATEGORY = "icons"
#: Body parts and the like describe WHICH bit of something: "dragon-head" is a creature, not a person.
#: Generic shapes and qualities ("ball", "bar", "scale", "bubble") likewise lose to any real noun.
WEAK_TOKENS = {"head", "face", "hand", "fist", "eye", "skull", "heart", "brain", "foot", "leg", "claw", "fang", "paw",
               "hoof", "mask", "hood", "wing", "tail", "bone", "egg", "feather", "shell",
               # ART7
               "arm", "body", "mouth", "tooth", "teeth", "tongue", "ear", "nose", "lip", "lips", "finger", "knee",
               "elbow", "profile", "ball", "bar", "scale", "bubble", "drop", "blob", "goo", "spiral", "swirl", "ray",
               "glow", "shot", "strike", "impact", "burning", "burn", "spinning", "falling", "fall", "rolling",
               "cube", "disc", "field", "wood", "stick", "pile", "rank", "level", "button", "time", "power",
               "electric", "electrical", "energy", "gear", "metal", "fire", "flame", "water", "love", "beak",
               "light", "trail", "spring", "coil", "crack", "dripping", "static", "bolt", "tap", "hook", "brush",
               "wheel", "tire", "tyre", "jaws", "platform", "cap", "top", "short", "tie", "suit", "can", "pot",
               "bowl", "glass", "glasse", "card", "pin", "mark", "seal", "stamp", "plus", "minus", "number",
               "circle", "square", "triangle", "hexagon", "pentagon", "star", "sun", "moon", "cross", "crystal",
               "sweet", "orange", "cut", "spin", "steam", "smoke", "gas", "health", "medical", "test", "tube",
               "jar", "bean", "pea", "toy", "game", "sport", "space", "wave", "tide", "shadow", "soul", "world"}
#: Generic shapes and adjectives that still name the icon when nothing else in the slug does,
#: but must not decide the sub-noun over a real one.
STOPWORDS = {"and", "of", "the", "a", "on", "in", "with", "to", "for", "at", "by", "up", "down", "front", "back",
             "side", "view", "small", "big", "large", "double", "triple", "single", "half", "full", "open",
             "closed", "broken", "old", "new", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0"}
#: sub-noun overrides: tokens whose ``sub:`` tag should name the family rather than the member, so the
#: browser's second facet row groups "aries" and "virgo" under sub:zodiac, "spain" under sub:country.
SUB_ALIASES: Dict[str, str] = {}
for _sub, _members in (
    ("zodiac", ("aquarius", "aries", "cancer", "capricorn", "gemini", "leo", "libra", "pisces", "sagittarius", "scorpio",
                "taurus", "virgo", "ophiuchus", "ursa-major", "zodiac")),
    ("country", ("africa", "algeria", "angola", "antarctica", "australia", "belgium", "bolivia", "brazil", "bulgaria",
                 "cambodia", "colombia", "corsica", "egypt", "france", "guatemala", "hungary", "iceland", "iraq",
                 "italia", "italy", "japan", "kenya", "latvia", "libya", "mexico", "moldova", "mongolia", "nigeria",
                 "paraguay", "peru", "poland", "portugal", "america", "korea", "spain", "lanka", "switzerland",
                 "tanzania", "texas", "tunisia", "uruguay", "venezuela", "england", "scotland", "ireland", "germany",
                 "russia", "china", "india", "canada", "usa", "greece", "turkey", "chile", "argentina", "cuba",
                 "union-jack")),
    ("dice", ("d4", "d6", "d8", "d10", "d12", "d20", "dice")),
    ("chess", ("chess", "chessboard", "empty-chessboard", "pawn", "rook", "bishop")),
    ("tetromino", ("i-brick", "j-brick", "l-brick", "o-brick", "s-brick", "t-brick", "z-brick")),
    ("gun", ("ak47", "ak47u", "autogun", "blunderbuss", "c96", "chaingun", "colt-m1911", "cz-skorpion", "famas",
             "fn-fal", "glock", "lee-enfield", "luger", "mac-10", "minigun", "mp-40", "mp5", "mp5k", "p90", "shotgun",
             "spectre-m4", "steyr-aug", "tec-9", "thompson-m1", "uzi", "walther-ppk", "pistol", "rifle", "revolver",
             "musket", "gun")),
    ("dinosaur", ("dimetrodon", "diplodocus", "parasaurolophus", "plesiosaurus", "pterodactylus", "stegosaurus",
                  "velociraptor", "archaeopteryx", "dinosaur")),
    ("egyptian-god", ("anubis", "bastet", "horus", "ra", "osiris")),
    ("traffic-light", ("traffic-lights", "traffic")),
    ("card", ("suits", "card")),
    # spellings left by _singular, and multi-word keys whose noun is plainer
    ("knife", ("kitchen-knive", "knive")), ("hex", ("hexe",)), ("slash", ("slashe", "crossed-slashes")),
    ("eyelash", ("eyelashe",)), ("clothes", ("clothe",)), ("glasses", ("glasse",)), ("bellows", ("bellow",)),
    ("scissors", ("scissor",)), ("shears", ("shear", "gardening-shears")), ("pliers", ("triple-plier", "plier")),
    ("binoculars", ("binocular",)), ("test-tube", ("tube",)),
):
    for _m in _members:
        SUB_ALIASES[_m] = _sub


def _singular(tok: str) -> str:
    if len(tok) > 4 and tok.endswith("ies"):
        return tok[:-3] + "y"
    if len(tok) > 3 and tok.endswith("s") and not tok.endswith("ss"):
        return tok[:-1]
    return tok


def icon_match(name: str) -> Tuple[str, Optional[str]]:
    """(category, sub-noun) of an icon from its slug ('castle-ruins' -> ('buildings', 'ruin')).

    Multi-word keys ('crystal-ball') beat single tokens; otherwise the LAST matching token wins - in
    English the head noun comes last ('dragon-shield' is a shield, 'sword-tower' a tower) - but weak
    tokens (body parts, shapes, qualities) count only when nothing else matches ('dragon-head' is a
    creature). A playing or tarot card names its family, not its face ('tarot-13-death' -> games / tarot).
    The sub-noun is the keyword that decided, or its family from SUB_ALIASES; None in ``icons``."""
    slug = name.lower()
    toks = [_singular(t) for t in slug.split("-") if t]
    raw_toks = [t for t in slug.split("-") if t]
    if toks and toks[0] in ("tarot", "card"):  # 'card-10-spades' is a card, not a spade
        return "games", toks[0]
    best: Optional[Tuple[int, str, str]] = None  # (-length, category, key): the LONGEST multi-word key wins
    padded = f"-{slug}-"  # whole tokens only: 'arc-triomphe' must not match inside 'xarc-triomphe'
    for cat, w in _MULTI_WORD_KEYS:
        if f"-{w}-" in padded or f"-{w}s-" in padded:
            if best is None or -len(w) < best[0]:
                best = (-len(w), cat, w)
    if best is not None:
        return best[1], SUB_ALIASES.get(best[2], best[2])
    for weak in (False, True):
        for tok, raw in zip(reversed(toks), reversed(raw_toks)):
            for t in (tok, raw):
                cat = _TOKEN_TO_CATEGORY.get(t)
                if cat and (t in WEAK_TOKENS) == weak:
                    return cat, SUB_ALIASES.get(t, t)
    return FALLBACK_CATEGORY, None


def icon_category(name: str) -> str:
    """Heuristic category of an icon from its slug ('castle-ruins' -> 'buildings'); see icon_match."""
    return icon_match(name)[0]


def icon_tags(name: str, category: str, sub: Optional[str] = None) -> List[str]:
    """Tags: 'icon', the category, ``sub:<noun>`` when given, and the meaningful name tokens
    (singular), at most 8 besides the sub tag."""
    out: List[str] = ["icon", category]
    for t in name.lower().split("-"):
        t = _singular(t)
        if len(t) >= 3 and t not in STOPWORDS and t not in out:
            out.append(t)
    out = out[:8]
    if sub:
        out.insert(2, f"sub:{sub}")
    return out


# ------------------------------------------------------------------------------ rendering

_BACKGROUND = re.compile(rb'<path\s+d="M0 0h512v512H0z"\s*/>')


def _rasterise(svg: bytes, size: int) -> bytes:
    import resvg_py  # Database/Maintainance/requirements.txt

    return bytes(resvg_py.svg_to_bytes(svg_string=svg.decode("utf-8"), width=size, height=size))


def render_icon(svg: bytes, rasterise: Optional[Callable[[bytes, int], bytes]] = None) -> bytes:
    """game-icons SVG (white glyph on a black 512² square) -> RGBA PNG: the white glyph on
    transparency with a soft dark outline, padded so the outline never clips."""
    from PIL import Image, ImageFilter

    rasterise = rasterise or _rasterise
    size, pad, ow = RENDER["size"], RENDER["pad"], RENDER["outline_px"]
    glyph_svg = _BACKGROUND.sub(b"", svg, count=1)
    inner = size - 2 * pad
    with Image.open(io.BytesIO(rasterise(glyph_svg, inner))) as im:
        alpha = im.convert("RGBA").getchannel("A")
    mask = Image.new("L", (size, size), 0)
    mask.paste(alpha, (pad, pad))
    # Outline = the glyph grown by ~ow px: a blur, then a steep curve (a soft-edged dilation).
    grown = mask.filter(ImageFilter.GaussianBlur(ow * 0.6)).point(lambda v: min(255, v * 6))
    grown = grown.filter(ImageFilter.GaussianBlur(1.2))
    r, g, b = (int(RENDER["outline"][i:i + 2], 16) for i in (1, 3, 5))
    out = Image.new("RGBA", (size, size), (r, g, b, 0))
    out.putalpha(grown)
    white = Image.new("RGBA", (size, size), (255, 255, 255, 0))
    white.putalpha(mask)
    out = Image.alpha_composite(out, white)
    buf = io.BytesIO()
    out.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


# ------------------------------------------------------------------------------ catalogue


def catalogue(manifest: dict, bank_root: str) -> List[dict]:
    """One dict per icon on disk listed by the manifest (no rendering, no DB)."""
    icons = manifest.get("icons") or {}
    authors = icons.get("authors") or {}
    rows = []
    for key, svg_sha in sorted((icons.get("icons") or {}).items()):
        author, _, name = key.partition("/")
        a = authors.get(author)
        if not a or not name:
            continue
        path = os.path.join(bank_root, "icons", "game-icons", author, f"{name}.svg")
        if not os.path.isfile(path):
            continue
        cat, sub = icon_match(name)
        rows.append({
            "key": f"{PACK}/{key}",
            "path": path,
            "svg_sha256": svg_sha,
            "name": name,
            "set_name": author,
            "category": cat,
            "tags": icon_tags(name, cat, sub),
            "raw": {
                "bank_key": f"{PACK}/{key}",
                "bank": PACK,
                "author": a["name"],
                "author_url": a.get("url"),
                "licence": a.get("licence", "CC-BY-3.0"),
                "credit": f"Icon made by {a['name']}, https://game-icons.net",
                "svg_sha256": svg_sha,
                "render": RENDER["version"],
                "draw_mode": "normal",
            },
        })
    return rows


# ------------------------------------------------------------------------------ DB

COLS = ("kind", "pack", "set_name", "category", "name", "tags", "asset_id", "width", "height", "anchor_x", "anchor_y",
        "paintable", "custom_colours", "raw_data")
CASTS = {"tags": "::text[]", "raw_data": "::jsonb", "anchor_x": "::real", "anchor_y": "::real", "asset_id": "::uuid",
         "width": "::int", "height": "::int", "custom_colours": "::int", "paintable": "::boolean"}


def default_assets_dir() -> str:
    env = os.environ.get("WW_ASSETS_DIR")
    if env:  # relative values are relative to Server/, as in app/core/config.py
        return os.path.normpath(os.path.join(REPO, "Server", env)) if not os.path.isabs(env) else env
    return os.path.join(ROOT, "assets")


def ensure_png(cur, assets_dir: str, png: bytes, key: str, cache: dict, write: bool):
    sha = hashlib.sha256(png).hexdigest()
    if sha in cache:
        return cache[sha]
    cur.execute("SELECT id FROM assets WHERE sha256 = %s", (sha,))
    hit = cur.fetchone()
    if hit:
        cache[sha] = hit[0]
        return hit[0]
    storage_path = f"{ICON_DIR}/{sha}.png"
    if write:
        full = os.path.join(assets_dir, *storage_path.split("/"))
        os.makedirs(os.path.dirname(full), exist_ok=True)
        if not os.path.isfile(full):
            with open(full + ".tmp", "wb") as fh:
                fh.write(png)
            os.replace(full + ".tmp", full)
    cur.execute(
        """INSERT INTO assets (filename, storage_path, asset_type, mime_type, width, height, file_size,
                               sha256, source, source_path, raw_data)
           VALUES (%s, %s, 'editor_asset', 'image/png', %s, %s, %s, %s, %s, %s, %s::jsonb) RETURNING id""",
        (key.rsplit("/", 1)[-1] + ".png", storage_path, RENDER["size"], RENDER["size"], len(png), sha, ASSET_SOURCE, key,
         json.dumps({"bank_key": key})),
    )
    cache[sha] = cur.fetchone()[0]
    return cache[sha]


def run(manifest: dict, bank_root: str, assets_dir: str, *, prune: bool = False, dry_run: bool = False,
        limit: Optional[int] = None, connect=None, render: Callable[[bytes], bytes] = render_icon, progress: bool = True) -> dict:
    import psycopg2

    from seed_editor_assets import db_settings, table_ready

    summary = {"ok": True, "icons": 0, "inserted": 0, "updated": 0, "unchanged": 0, "rendered": 0, "pruned": 0, "problems": []}
    rows = catalogue(manifest, bank_root)
    if limit:
        rows = rows[:limit]
    summary["icons"] = len(rows)
    conn = (connect or (lambda: psycopg2.connect(**db_settings())))()
    try:
        cur = conn.cursor()
        missing = table_ready(cur)
        if missing:
            summary.update(ok=False, problems=["not ready: " + ", ".join(missing)])
            return summary
        cur.execute("SELECT raw_data->>'bank_key', id, raw_data->>'svg_sha256', (raw_data->>'render')::int, asset_id "
                    "FROM editor_assets WHERE source = %s AND raw_data ? 'bank_key'", (SOURCE,))
        existing = {k: (i, s, rv, a) for k, i, s, rv, a in cur.fetchall()}
        cache: dict = {}
        placeholders = ", ".join(f"%s{CASTS.get(c, '')}" for c in COLS)
        started = last = time.time()
        for n, r in enumerate(rows, 1):
            ex = existing.get(r["key"])
            # ex = (editor_assets id, svg sha256, render version, asset id)
            if ex and ex[1] == r["svg_sha256"] and ex[2] == RENDER["version"]:
                asset_id = ex[3]
            else:
                with open(r["path"], "rb") as fh:
                    svg = fh.read()
                try:
                    png = render(svg)
                except Exception as exc:  # a malformed SVG must not stop the other 4,000
                    summary["problems"].append(f"{r['key']}: render failed ({exc})")
                    continue
                summary["rendered"] += 1
                asset_id = ensure_png(cur, assets_dir, png, r["key"], cache, not dry_run)
            tags, raw = asset_styles.with_style(r["tags"], r["raw"], asset_styles.ICON_STYLE)  # Plan/09 ART1
            vals = ("stamp", PACK, r["set_name"], r["category"], r["name"], tags, str(asset_id), RENDER["size"],
                    RENDER["size"], 0.5, 0.5, False, 0, json.dumps(raw, sort_keys=True))
            if ex is None:
                cur.execute(f"INSERT INTO editor_assets (source, default_scale, {', '.join(COLS)}) VALUES (%s, %s, {placeholders})",
                            (SOURCE, DEFAULT_SCALE) + vals)
                summary["inserted"] += 1
            else:
                cur.execute(
                    f"UPDATE editor_assets SET ({', '.join(COLS)}) = ({placeholders}) "
                    f"WHERE id = %s AND ({', '.join(COLS)}) IS DISTINCT FROM ({placeholders})",
                    vals + (ex[0],) + vals,
                )
                summary["updated" if cur.rowcount else "unchanged"] += 1
            if progress and time.time() - last > 3:
                last = time.time()
                print(f"  {n}/{len(rows)} icons ({summary['rendered']} rendered, {time.time() - started:.0f}s)", flush=True)
        gone: List[str] = []
        if prune and not limit:
            keep = {r["key"] for r in rows}
            stale = [str(v[0]) for k, v in existing.items() if k not in keep]
            if stale:
                cur.execute("DELETE FROM editor_assets WHERE id = ANY(%s::uuid[])", (stale,))
                summary["pruned"] = cur.rowcount
        if prune:
            cur.execute(
                """DELETE FROM assets a WHERE a.asset_type = 'editor_asset' AND a.source = %s
                   AND NOT EXISTS (SELECT 1 FROM editor_assets e WHERE e.asset_id = a.id OR e.colour_mask_asset_id = a.id)
                   RETURNING storage_path""", (ASSET_SOURCE,))
            gone = [p for (p,) in cur.fetchall()]
        if dry_run:
            conn.rollback()
        else:
            conn.commit()
            for p in gone:
                full = os.path.join(assets_dir, *p.split("/"))
                if os.path.isfile(full):
                    os.remove(full)
        cur.execute("SELECT category, count(*) FROM editor_assets WHERE source = %s GROUP BY 1 ORDER BY 2 DESC", (SOURCE,))
        summary["categories"] = dict(cur.fetchall())
        return summary
    finally:
        conn.close()


def load_manifest(path: str = MANIFEST) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--prune", action="store_true", help="delete bank rows whose icon left the manifest")
    ap.add_argument("--dry-run", action="store_true", help="do everything, then roll back (no files written)")
    ap.add_argument("--limit", type=int, default=None, help="only the first N icons (trying the look)")
    ap.add_argument("--assets-dir", default=None, help="WorldWatcher assets dir (default WW_ASSETS_DIR or Database/Maintainance/assets)")
    ap.add_argument("--json", action="store_true", help="print the summary as one JSON line")
    a = ap.parse_args()
    if not os.path.isfile(MANIFEST):
        sys.exit(f"{MANIFEST} not found - run fetch_asset_bank.py first")
    bank_root = os.path.join(ROOT, "assets", "editor", "bank")
    result = run(load_manifest(), bank_root, a.assets_dir or default_assets_dir(), prune=a.prune, dry_run=a.dry_run, limit=a.limit)
    if a.json:
        print(json.dumps(result, default=str))
    else:
        print(f"icons: {result['icons']}; editor_assets: {result['inserted']} inserted, {result['updated']} updated, "
              f"{result['unchanged']} unchanged, {result['pruned']} pruned; {result['rendered']} rendered"
              + (" [dry run, rolled back]" if a.dry_run else ""))
        for cat, n in (result.get("categories") or {}).items():
            print(f"  {cat:12} {n}")
        for msg in result["problems"][:30]:
            print("  ! " + msg)
    sys.exit(0 if result["ok"] else 2)
