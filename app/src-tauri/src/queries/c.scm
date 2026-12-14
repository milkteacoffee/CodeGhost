; C 精确符号查询。约定与现有 .scm 一致：@name 捕获标识符节点，
; @definition.<kind> 捕获定义节点，describe_symbol 会剥离 "definition." 前缀作为 kind。
;
; 安全边界：只捕获 function_definition（带函数体的定义）与 function_declarator
; 直接包裹 identifier 的 declaration（即函数原型）。普通变量声明
; `int x = 5;`、函数指针别名 `int (*get)();` 的 declarator 不是
; function_declarator(identifier)，不会被误判为函数。
(function_definition
  declarator: (function_declarator
    declarator: [(identifier) (pointer_declarator (identifier))
      (pointer_declarator (pointer_declarator (identifier)))] @name)) @definition.function
(declaration
  declarator: (function_declarator
    declarator: (identifier) @name)) @definition.function
(struct_specifier name: (type_identifier) @name) @definition.struct
(union_specifier name: (type_identifier) @name) @definition.union
(enum_specifier name: (type_identifier) @name) @definition.enum
