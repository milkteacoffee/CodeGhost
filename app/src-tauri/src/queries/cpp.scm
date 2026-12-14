; C++ 精确符号查询。约定与现有 .scm 一致：@name 捕获标识符节点，
; @definition.<kind> 捕获定义节点，describe_symbol 会剥离 "definition." 前缀作为 kind。
;
; 安全边界：类外自由函数用 identifier/field_identifier/pointer_declarator 形式；
; 类外定义的成员函数 `Return Type Class::method()` 用 qualified_identifier 命中，
; 标记为 method（带作用域）。类内方法声明 `void bar();` 走 field_declaration 规则。
; 普通成员变量 `int x = 5;` 的 declarator 不是 function_declarator，不会被误判。
(function_definition
  declarator: (function_declarator
    declarator: [(identifier) (field_identifier)
      (pointer_declarator (field_identifier))] @name)) @definition.function
(function_definition
  declarator: (function_declarator
    declarator: (qualified_identifier
      name: (field_identifier) @name))) @definition.method
(field_declaration
  declarator: (function_declarator
    declarator: [(identifier) (field_identifier)] @name)) @definition.method
(class_specifier name: (type_identifier) @name) @definition.class
(struct_specifier name: (type_identifier) @name) @definition.struct
(union_specifier name: (type_identifier) @name) @definition.union
(enum_specifier name: (type_identifier) @name) @definition.enum
(namespace_definition name: [(namespace_identifier) (nested_namespace_specifier)] @name) @definition.namespace
