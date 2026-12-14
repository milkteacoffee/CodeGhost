; C# 精确符号查询。约定与现有 .scm 一致：@name 捕获标识符节点，
; @definition.<kind> 捕获定义节点，describe_symbol 会剥离 "definition." 前缀作为 kind。
(class_declaration name: (identifier) @name) @definition.class
(interface_declaration name: (identifier) @name) @definition.interface
(struct_declaration name: (identifier) @name) @definition.struct
(enum_declaration name: (identifier) @name) @definition.enum
(method_declaration name: (identifier) @name) @definition.method
(constructor_declaration name: (identifier) @name) @definition.method
(field_declaration (variable_declaration (variable_declarator name: (identifier) @name))) @definition.field
(namespace_declaration name: [(identifier) (qualified_name) (alias_qualified_name) (generic_name)] @name) @definition.namespace
