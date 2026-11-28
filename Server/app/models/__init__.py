"""Import every model so they register on Base.metadata for Alembic autogenerate."""
from app.models.article import Article, ArticleFolder, ArticleStockItem
from app.models.bastions import Bastion, BastionFacility, BastionFacilityInstance
from app.models.campaign import (
    Campaign,
    Character,
    Faction,
    FactionRelation,
    Location,
    Quest,
)
from app.models.combat import Combat, Combatant
from app.models.creatures import Creature, CreatureAction
from app.models.entity_revision import EntityRevision
from app.models.encounters import (
    Encounter,
    EncounterCombatBlock,
    EncounterCreature,
    EncounterExplorationBlock,
    EncounterNpc,
    EncounterReward,
    EncounterSocialBlock,
    EncounterTable,
    EncounterTableCreature,
)
from app.models.items import Item
from app.models.maps import Map, MapFloor, MapShape, MapTag, MapToken, TokenLibrary
from app.models.note import Note, NoteFolder
from app.models.raw_entity import RawEntity
from app.models.reference import (
    Asset,
    Condition,
    Effect,
    RandomAppearance,
    RandomDungeonQuirk,
    RandomDungeonStateOfRuin,
    RandomMotivation,
    RandomName,
    RandomPersonality,
    RandomPitfall,
    RandomProfession,
    RandomRelationship,
    RandomSecret,
    RandomSettlementCalamity,
    RandomSettlementClaimToFame,
    RandomSettlementDefiningTrait,
    RandomSettlementEconomicSource,
    RandomSettlementLocalLeader,
    RandomSettlementRumorHook,
    RandomShopType,
    RandomTavernNamePart,
    Source,
)
from app.models.random_tables import (
    Category,
    EncounterTag,
    Generator,
    GeneratorComponent,
    GeneratorTag,
    RandomTable,
    RandomTableTag,
    Tag,
    TableColumn,
    TableEntry,
    TableEntryTag,
    TableFormat,
)
from app.models.item_usage import ItemUsage
from app.models.session_chat import SessionChat
from app.models.spells import Spell
from app.models.world import World

__all__ = [
    "World",
    "Article",
    "ArticleFolder",
    "ArticleStockItem",
    "Source",
    "Asset",
    "Condition",
    "Effect",
    "RandomName",
    "RandomProfession",
    "RandomMotivation",
    "RandomPitfall",
    "RandomAppearance",
    "RandomSecret",
    "RandomPersonality",
    "RandomRelationship",
    "RandomDungeonStateOfRuin",
    "RandomDungeonQuirk",
    "RandomShopType",
    "RandomTavernNamePart",
    "RandomSettlementDefiningTrait",
    "RandomSettlementClaimToFame",
    "RandomSettlementCalamity",
    "RandomSettlementLocalLeader",
    "RandomSettlementEconomicSource",
    "RandomSettlementRumorHook",
    "Creature",
    "CreatureAction",
    "Spell",
    "Item",
    "Campaign",
    "Character",
    "Location",
    "Faction",
    "FactionRelation",
    "Quest",
    "Map",
    "MapFloor",
    "MapTag",
    "TokenLibrary",
    "MapToken",
    "MapShape",
    "Encounter",
    "EncounterCreature",
    "EncounterTable",
    "EncounterTableCreature",
    "EncounterCombatBlock",
    "EncounterSocialBlock",
    "EncounterExplorationBlock",
    "EncounterNpc",
    "EncounterReward",
    "Combat",
    "Combatant",
    "RawEntity",
    "BastionFacility",
    "Bastion",
    "BastionFacilityInstance",
    "Note",
    "NoteFolder",
    "ItemUsage",
    "EntityRevision",
    "SessionChat",
    "Category",
    "Tag",
    "RandomTableTag",
    "EncounterTag",
    "GeneratorTag",
    "TableFormat",
    "RandomTable",
    "TableColumn",
    "TableEntry",
    "TableEntryTag",
    "Generator",
    "GeneratorComponent",
]

# Readable URL slugs (R8): every ORM flush that creates or renames a world, campaign, map,
# note, article or session chat gives it a scoped-unique slug. See app/services/slugs.py.
from app.services.slugs import install_slug_hooks  # noqa: E402

install_slug_hooks()
