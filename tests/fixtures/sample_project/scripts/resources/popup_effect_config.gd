class_name PopupEffectConfig
extends Resource

@export var duration: float = 0.8
@export_range(0.0, 1.0) var fade_start_ratio: float = 0.5
@export var motion_curve: Curve
@export var tint_color: Color = Color(1, 1, 1, 1)
