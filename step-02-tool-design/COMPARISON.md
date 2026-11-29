# Bad vs good tool design

| | Bad: `do_it` | Good: `create_note` |
|---|---|---|
| Name | Vague, says nothing about what it does | Verb plus noun, clear |
| Description | "does stuff" | Says when to use it and what it returns |
| Input schema | `a`, `b`, `c`, with `any` and no limits | `title`, `body`, `category` with length limits and an enum |
| Annotations | None | `readOnlyHint`, `destructiveHint` set correctly |
| Output | Plain text only | Text plus structured content |
| Errors | Nothing useful | Tells the model which tool to call next |

## Why the good one gets called correctly more often
The model chooses a tool only from its name, description and schema. With
`do_it` it has to guess what `a`, `b` and `c` mean, so it picks wrong
or fills them with bad values. With `create_note` the description says
when to use it, and the enum and limits reject bad input early.