class_name UnitData
extends Resource

@export_category("stats")
@export var unit_name: String = "Unit"
@export var max_hp: int = 100
@export var element: ElementDefs.ElementType = ElementDefs.ElementType.NONE
@export var recruit_cost: Array[CurrencyCost] = []
@export var traits: Array[UnitTrait] = []
@export var unlock_conditions: Array[RequirementCondition] = []
@export var abilities: Array[AbilityData] = []
