class_name ItemData
extends Resource

enum Rarity {
	COMMON = 0,
	RARE = 1,
	EPIC = 2,
}

@export_category("base")
## Display name of the sample item
@export var item_name: String = "Sample Item"
@export_multiline var description: String = ""
@export var rarity: Rarity = Rarity.COMMON
@export var allowed_roles: Array[UnitTags.RoleTag] = []
@export var unlock_conditions: Array[RequirementCondition] = []

@export_category("visual")
@export_group("Sprite")
@export var sprite_offset: Vector2 = Vector2(0, -16)
@export var icon: Texture2D
