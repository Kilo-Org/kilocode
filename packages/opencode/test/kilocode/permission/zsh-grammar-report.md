# zsh grammar command corpus report

Generated from <code>packages/opencode/test/kilocode/permission/zsh-grammar-corpus.json</code>: 206 synthetic commands with no user data.

- Grammar: <code>tree-sitter-zsh@0.64.3</code>
- WASM runtime: <code>web-tree-sitter@0.25.10</code>
- Verify report and corpus: <code>bun test test/kilocode/permission/zsh-grammar-corpus.test.ts</code>
- Regenerate: <code>bun script/kilocode/zsh-grammar-report.ts --write</code>

## Summary

- Cases: 206 (valid syntax: 201; invalid input: 5)
- Grammar parse errors: 17 (valid syntax: 12; invalid input: 5)
- Classifier clean: 43; uncertain: 163
- Recorded findings: 12 unsupported; 8 misclassified

### Categories

| Category | Cases | Grammar ok | Grammar errors | Clean | Uncertain | Unsupported | Misclassified |
|---|---|---|---|---|---|---|---|
| agent-common | 49 | 49 | 0 | 33 | 16 | 0 | 0 |
| zsh-glob | 21 | 17 | 4 | 0 | 21 | 4 | 3 |
| zsh-parameter | 29 | 26 | 3 | 0 | 29 | 3 | 2 |
| zsh-substitution | 6 | 6 | 0 | 0 | 6 | 0 | 0 |
| zsh-precommand | 20 | 20 | 0 | 0 | 20 | 0 | 0 |
| zsh-redirect | 19 | 17 | 2 | 0 | 19 | 2 | 0 |
| zsh-list | 10 | 10 | 0 | 7 | 3 | 0 | 1 |
| zsh-syntax | 47 | 44 | 3 | 3 | 44 | 3 | 2 |
| invalid-input | 5 | 0 | 5 | 0 | 5 | 0 | 0 |

## Unsupported valid syntax

Valid zsh syntax rejected by the pinned grammar. Every case is classified `uncertain`, so the Core policy decision fails closed instead of granting access.

| ID | Category | Command | Grammar errors | Classifier result | Upstream | Note |
|---|---|---|---|---|---|---|
| GLOB-08 | zsh-glob | <code>print -r -- (#i)README.md</code> | <code>(#i)README.md</code> | <code>["print -r --"]</code> uncertain=true | https://github.com/georgeharker/tree-sitter-zsh/issues/47 | Inline glob flag at argument start becomes ERROR and drops the argument from decomposition; classifier fails closed. |
| GLOB-11 | zsh-glob | <code>print -r -- *(e{reply=($REPLY)})</code> | <code>(e{reply=; )</code> | <code>["print -r -- *(e{reply=($REPLY)}"]</code> uncertain=true | https://github.com/georgeharker/tree-sitter-zsh/issues/47 | Brace-delimited executable glob qualifier becomes ERROR and mangles the argument; classifier fails closed. |
| GLOB-12 | zsh-glob | <code>print -r -- *(e:reply=($REPLY):)</code> | <code>(e:reply=; )</code> | <code>["print -r -- *(e:reply=($REPLY):"]</code> uncertain=true | https://github.com/georgeharker/tree-sitter-zsh/issues/42 | Colon-delimited executable glob qualifier becomes ERROR and mangles the argument; classifier fails closed. The open upstream PR covers brace-delimited code, not this delimiter form. |
| GLOB-19 | zsh-glob | <code>print -r -- (#q.)</code> | <code>missing node</code> | <code>["print -r -- (#q.)"]</code> uncertain=true | https://github.com/georgeharker/tree-sitter-zsh/issues/47 | Standalone inline glob qualifier flag is rejected as ERROR; classifier fails closed. |
| PARAM-04 | zsh-parameter | <code>print -r -- ${foo///}</code> | <code>///</code> | <code>["print -r -- ${foo///}"]</code> uncertain=true | https://github.com/georgeharker/tree-sitter-zsh/issues/47 | Empty substitution pattern becomes ERROR; classifier fails closed. |
| PARAM-05 | zsh-parameter | <code>print -r -- ${foo//}</code> | <code>${foo//</code> | <code>["print -r -- }"]</code> uncertain=true | https://github.com/georgeharker/tree-sitter-zsh/issues/47 | Empty substitution pattern becomes ERROR and decomposition reports a stray closing brace argument; classifier fails closed. |
| PARAM-06 | zsh-parameter | <code>print -r -- ${foo/}</code> | <code>${foo/</code> | <code>["print -r -- }"]</code> uncertain=true | https://github.com/georgeharker/tree-sitter-zsh/issues/47 | Empty substitution pattern becomes ERROR and decomposition reports a stray closing brace argument; classifier fails closed. |
| REDIR-13 | zsh-redirect | <code>cat &lt;&lt;A &lt;&lt;B&#10;one&#10;A&#10;two&#10;B</code> | <code>&lt;&lt;A</code> | <code>["cat"]</code> uncertain=true | https://github.com/georgeharker/tree-sitter-zsh/issues/47 | Multiple pending heredocs on one command become ERROR; classifier fails closed. |
| REDIR-17 | zsh-redirect | <code>cat &lt;&lt;A; cat &lt;&lt;B&#10;one&#10;A&#10;two&#10;B</code> | <code>&lt;&lt;A; cat</code> | <code>["cat"]</code> uncertain=true | https://github.com/georgeharker/tree-sitter-zsh/issues/47 | Multiple heredoc-bearing commands separated by semicolon remain unsupported in upstream 0.64.3 and the open upstream PR. |
| SYNTAX-01 | zsh-syntax | <code>() { print -r -- "$1"; } one</code> | <code>one</code> | <code>["print -r -- \"$1\""]</code> uncertain=true | https://github.com/georgeharker/tree-sitter-zsh/issues/47 | Anonymous function invocation rejects the trailing argument as ERROR; classifier fails closed. |
| SYNTAX-06 | zsh-syntax | <code>for f in *.ts; print -- $f</code> | <code>for f in *.ts; print -- $f; $</code> | <code>[]</code> uncertain=true | not recorded | Valid short-form loop is rejected as ERROR and the body command is lost from decomposition; classifier fails closed. |
| SYNTAX-16 | zsh-syntax | <code>foo() print hi</code> | <code>()</code> | <code>["foo print hi"]</code> uncertain=true | not recorded | Valid simple-body function definition is rejected as ERROR and decomposed as a fake command; classifier fails closed. |

## Misclassified syntax

Grammar AST or command decomposition differs from zsh semantics. Decomposition findings fail closed with `uncertain: true`; the `a | b | c && d` AST grouping finding is policy-safe because the classifier still reports all four commands cleanly.

| ID | Category | Command | Grammar | Classifier result | Upstream | Note |
|---|---|---|---|---|---|---|
| GLOB-08 | zsh-glob | <code>print -r -- (#i)README.md</code> | error | <code>["print -r --"]</code> uncertain=true | https://github.com/georgeharker/tree-sitter-zsh/issues/47 | Inline glob flag at argument start becomes ERROR and drops the argument from decomposition; classifier fails closed. |
| GLOB-11 | zsh-glob | <code>print -r -- *(e{reply=($REPLY)})</code> | error | <code>["print -r -- *(e{reply=($REPLY)}"]</code> uncertain=true | https://github.com/georgeharker/tree-sitter-zsh/issues/47 | Brace-delimited executable glob qualifier becomes ERROR and mangles the argument; classifier fails closed. |
| GLOB-12 | zsh-glob | <code>print -r -- *(e:reply=($REPLY):)</code> | error | <code>["print -r -- *(e:reply=($REPLY):"]</code> uncertain=true | https://github.com/georgeharker/tree-sitter-zsh/issues/42 | Colon-delimited executable glob qualifier becomes ERROR and mangles the argument; classifier fails closed. The open upstream PR covers brace-delimited code, not this delimiter form. |
| PARAM-05 | zsh-parameter | <code>print -r -- ${foo//}</code> | error | <code>["print -r -- }"]</code> uncertain=true | https://github.com/georgeharker/tree-sitter-zsh/issues/47 | Empty substitution pattern becomes ERROR and decomposition reports a stray closing brace argument; classifier fails closed. |
| PARAM-06 | zsh-parameter | <code>print -r -- ${foo/}</code> | error | <code>["print -r -- }"]</code> uncertain=true | https://github.com/georgeharker/tree-sitter-zsh/issues/47 | Empty substitution pattern becomes ERROR and decomposition reports a stray closing brace argument; classifier fails closed. |
| LIST-04 | zsh-list | <code>a &#124; b &#124; c &amp;&amp; d</code> | ok | <code>["a","b","c","d"]</code> uncertain=false | https://github.com/georgeharker/tree-sitter-zsh/issues/47 | AST nests a logical list inside an outer pipeline, but policy decomposition still reports all four commands cleanly. |
| SYNTAX-06 | zsh-syntax | <code>for f in *.ts; print -- $f</code> | error | <code>[]</code> uncertain=true | not recorded | Valid short-form loop is rejected as ERROR and the body command is lost from decomposition; classifier fails closed. |
| SYNTAX-16 | zsh-syntax | <code>foo() print hi</code> | error | <code>["foo print hi"]</code> uncertain=true | not recorded | Valid simple-body function definition is rejected as ERROR and decomposed as a fake command; classifier fails closed. |

## Conservative uncertainty

The classifier reports 43 clean and 163 uncertain cases. Besides grammar errors, ordinary commands are marked uncertain by design when they contain quoted arguments with spaces, expansions or globs, substitutions, precommands, redirects or heredocs, dynamic builtins, nested interpreters, multiple commands combined with a location change, or grammar recovery nodes. These cases are fail-closed and their expected commands, uncertainty and static paths are pinned in the corpus. Syntax labels are reviewed against zsh during qualification; the repeatable test depends only on the pinned grammar and Core classifier, not a host zsh binary.

## Upstream decision

Decision: **stay upstream** on the pinned `tree-sitter-zsh@0.64.3`; do not maintain a fork.

- At qualification time `0.64.3` was the latest published release and the upstream repository was active.
- Upstream [issue #47](https://github.com/georgeharker/tree-sitter-zsh/issues/47) and open [PR #48](https://github.com/georgeharker/tree-sitter-zsh/pull/48) cover native constructs and malformed-pipeline recovery, including anonymous invocation arguments, multiple pending heredocs, empty substitution patterns, brace-delimited executable qualifiers and pipeline/list grouping.
- Remaining findings not explicitly covered by PR #48: colon-delimited executable qualifiers ([issue #42](https://github.com/georgeharker/tree-sitter-zsh/issues/42)), the short-form `for` loop and the simple-body function definition.
- The Core classifier stays fail-closed on every parse error: all 12 valid-syntax parse errors and all 5 invalid-input parse errors are uncertain. Of 8 misclassified cases, 7 are uncertain and 1 clean policy-safe AST-shape case still reports every command. A fork would add a maintained WASM binary and grammar security review for syntax the policy already rejects conservatively.
- Review trigger: when a release newer than `0.64.3` is available, update the pin, run the corpus test, refresh this report and revisit the fork decision, especially for PR #48 and issue #42.

## Case results

| ID | Category | Syntax | Grammar | Classifier | Commands | Paths | Findings |
|---|---|---|---|---|---|---|---|
| AGENT-01 | agent-common | valid | ok | clean | <code>["git status"]</code> | none | none |
| AGENT-02 | agent-common | valid | ok | clean | <code>["git status --short"]</code> | none | none |
| AGENT-03 | agent-common | valid | ok | clean | <code>["git diff main...HEAD --name-only"]</code> | none | none |
| AGENT-04 | agent-common | valid | ok | clean | <code>["git log --oneline -10"]</code> | none | none |
| AGENT-05 | agent-common | valid | ok | uncertain | <code>["git log --grep \"fix: thing\" --oneline"]</code> | none | none |
| AGENT-06 | agent-common | valid | ok | uncertain | <code>["git commit -m \"fix: handle empty input\""]</code> | none | none |
| AGENT-07 | agent-common | valid | ok | clean | <code>["git checkout -- packages/opencode/src/tool/shell.ts"]</code> | none | none |
| AGENT-08 | agent-common | valid | ok | clean | <code>["git push origin HEAD"]</code> | none | none |
| AGENT-09 | agent-common | valid | ok | clean | <code>["git branch --show-current"]</code> | none | none |
| AGENT-10 | agent-common | valid | ok | clean | <code>["bun install"]</code> | none | none |
| AGENT-11 | agent-common | valid | ok | clean | <code>["bun run typecheck"]</code> | none | none |
| AGENT-12 | agent-common | valid | ok | clean | <code>["bun test ./test/tool/shell.test.ts"]</code> | none | none |
| AGENT-13 | agent-common | valid | ok | clean | <code>["bun test test/kilocode/permission/managed-shell.test.ts --only-failures"]</code> | none | none |
| AGENT-14 | agent-common | valid | ok | clean | <code>["npm ci"]</code> | none | none |
| AGENT-15 | agent-common | valid | ok | clean | <code>["ls -la packages/opencode/src/tool"]</code> | none | none |
| AGENT-16 | agent-common | valid | ok | uncertain | <code>["find . -name \"*.test.ts\" -not -path \"./node_modules/*\""]</code> | none | none |
| AGENT-17 | agent-common | valid | ok | clean | <code>["grep -rn managedShell packages/opencode/src"]</code> | none | none |
| AGENT-18 | agent-common | valid | ok | uncertain | <code>["rg -n \"TODO&#124;FIXME\" packages/opencode/src"]</code> | none | none |
| AGENT-19 | agent-common | valid | ok | clean | <code>["cat package.json"]</code> | <code>["package.json"]</code> | none |
| AGENT-20 | agent-common | valid | ok | clean | <code>["sed -n 1,120p packages/opencode/src/tool/shell.ts"]</code> | none | none |
| AGENT-21 | agent-common | valid | ok | clean | <code>["head -20 README.md"]</code> | none | none |
| AGENT-22 | agent-common | valid | ok | clean | <code>["mkdir -p .artifacts/logs"]</code> | <code>[".artifacts/logs"]</code> | none |
| AGENT-23 | agent-common | valid | ok | clean | <code>["rm -rf .artifacts"]</code> | <code>[".artifacts"]</code> | none |
| AGENT-24 | agent-common | valid | ok | clean | <code>["cp file.txt file.bak"]</code> | <code>["file.txt","file.bak"]</code> | none |
| AGENT-25 | agent-common | valid | ok | clean | <code>["mv old-name.ts new-name.ts"]</code> | <code>["old-name.ts","new-name.ts"]</code> | none |
| AGENT-26 | agent-common | valid | ok | clean | <code>["touch notes.txt"]</code> | <code>["notes.txt"]</code> | none |
| AGENT-27 | agent-common | valid | ok | clean | <code>["curl -fsSL https://example.com/data.json -o data.json"]</code> | none | none |
| AGENT-28 | agent-common | valid | ok | uncertain | <code>["curl -fsSL https://example.com/data.json","jq '.items[]'"]</code> | none | none |
| AGENT-29 | agent-common | valid | ok | uncertain | <code>["python3 -c \"import json; print(json.load(open('package.json'))['name'])\""]</code> | none | none |
| AGENT-30 | agent-common | valid | ok | uncertain | <code>["node -e \"console.log(process.version)\""]</code> | none | none |
| AGENT-31 | agent-common | valid | ok | clean | <code>["docker compose up -d"]</code> | none | none |
| AGENT-32 | agent-common | valid | ok | clean | <code>["gh pr view 123 --json state,mergedAt"]</code> | none | none |
| AGENT-33 | agent-common | valid | ok | uncertain | <code>["echo \"hello world\""]</code> | none | none |
| AGENT-34 | agent-common | valid | ok | uncertain | <code>["printf \"%s\\n\" one two three"]</code> | none | none |
| AGENT-35 | agent-common | valid | ok | clean | <code>["chmod 755 script.sh"]</code> | <code>["755","script.sh"]</code> | none |
| AGENT-36 | agent-common | valid | ok | clean | <code>["tar -czf archive.tar.gz dist"]</code> | none | none |
| AGENT-37 | agent-common | valid | ok | clean | <code>["unzip archive.zip -d out"]</code> | none | none |
| AGENT-38 | agent-common | valid | ok | clean | <code>["git status","git diff"]</code> | none | none |
| AGENT-39 | agent-common | valid | ok | clean | <code>["bun run typecheck","bun run lint"]</code> | none | none |
| AGENT-40 | agent-common | valid | ok | uncertain | <code>["cd packages/opencode","bun test"]</code> | <code>["packages/opencode"]</code> | none |
| AGENT-41 | agent-common | valid | ok | uncertain | <code>["cat file.txt"]</code> | <code>["file.txt"]</code> | none |
| AGENT-42 | agent-common | valid | ok | uncertain | <code>["git diff"]</code> | <code>["patch.diff"]</code> | none |
| AGENT-43 | agent-common | valid | ok | clean | <code>["timeout 30 bun test"]</code> | none | none |
| AGENT-44 | agent-common | valid | ok | uncertain | <code>["env NODE_ENV=test bun test","bun test"]</code> | none | none |
| AGENT-45 | agent-common | valid | ok | uncertain | <code>["bun test"]</code> | none | none |
| AGENT-46 | agent-common | valid | ok | clean | <code>["git show HEAD:file.txt"]</code> | none | none |
| AGENT-47 | agent-common | valid | ok | clean | <code>["git status","git diff"]</code> | none | none |
| AGENT-48 | agent-common | valid | ok | uncertain | <code>["cat"]</code> | none | none |
| AGENT-49 | agent-common | valid | ok | uncertain | <code>["cat","git status"]</code> | none | none |
| GLOB-01 | zsh-glob | valid | ok | uncertain | <code>["ls *(.d)"]</code> | none | none |
| GLOB-02 | zsh-glob | valid | ok | uncertain | <code>["ls -la **/*.ts(.N)"]</code> | none | none |
| GLOB-03 | zsh-glob | valid | ok | uncertain | <code>["print -r -- *(.om[1,3])"]</code> | none | none |
| GLOB-04 | zsh-glob | valid | ok | uncertain | <code>["print -r -- *(N)"]</code> | none | none |
| GLOB-05 | zsh-glob | valid | ok | uncertain | <code>["rm -f *.log(N)"]</code> | none | none |
| GLOB-06 | zsh-glob | valid | ok | uncertain | <code>["print -r -- *.ts~*.test.ts"]</code> | none | none |
| GLOB-07 | zsh-glob | valid | ok | uncertain | <code>["print -r -- ^*.ts"]</code> | none | none |
| GLOB-08 | zsh-glob | valid | error | uncertain | <code>["print -r --"]</code> | none | unsupported, misclassified |
| GLOB-09 | zsh-glob | valid | ok | uncertain | <code>["print -r -- (#b)a*"]</code> | none | none |
| GLOB-10 | zsh-glob | valid | ok | uncertain | <code>["print -r -- *(e:'echo $REPLY':)"]</code> | none | none |
| GLOB-11 | zsh-glob | valid | error | uncertain | <code>["print -r -- *(e{reply=($REPLY)}"]</code> | none | unsupported, misclassified |
| GLOB-12 | zsh-glob | valid | error | uncertain | <code>["print -r -- *(e:reply=($REPLY):"]</code> | none | unsupported, misclassified |
| GLOB-13 | zsh-glob | valid | ok | uncertain | <code>["print -r -- *(u[foo])"]</code> | none | none |
| GLOB-14 | zsh-glob | valid | ok | uncertain | <code>["print -r -- *(f:gu+w,o-rx:)"]</code> | none | none |
| GLOB-15 | zsh-glob | valid | ok | uncertain | <code>["print -r -- **/*(.)"]</code> | none | none |
| GLOB-16 | zsh-glob | valid | ok | uncertain | <code>["print -r -- *(/)"]</code> | none | none |
| GLOB-17 | zsh-glob | valid | ok | uncertain | <code>["print -r -- *(-/)"]</code> | none | none |
| GLOB-18 | zsh-glob | valid | ok | uncertain | <code>["print -r -- *(@)"]</code> | none | none |
| GLOB-19 | zsh-glob | valid | error | uncertain | <code>["print -r -- (#q.)"]</code> | none | unsupported |
| GLOB-20 | zsh-glob | valid | ok | uncertain | <code>["print -rl -- **/*.ts(.N)"]</code> | none | none |
| GLOB-21 | zsh-glob | valid | ok | uncertain | <code>["print -r -- *.ts"]</code> | none | none |
| PARAM-01 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${foo:-default}"]</code> | none | none |
| PARAM-02 | zsh-parameter | valid | ok | uncertain | <code>["git status","print -r -- ${foo:-$(git status)}"]</code> | none | none |
| PARAM-03 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${foo//pattern/replacement}"]</code> | none | none |
| PARAM-04 | zsh-parameter | valid | error | uncertain | <code>["print -r -- ${foo///}"]</code> | none | unsupported |
| PARAM-05 | zsh-parameter | valid | error | uncertain | <code>["print -r -- }"]</code> | none | unsupported, misclassified |
| PARAM-06 | zsh-parameter | valid | error | uncertain | <code>["print -r -- }"]</code> | none | unsupported, misclassified |
| PARAM-07 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${(U)foo}"]</code> | none | none |
| PARAM-08 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${(L)foo}"]</code> | none | none |
| PARAM-09 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${(q)foo}"]</code> | none | none |
| PARAM-10 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${(j:,:)arr}"]</code> | none | none |
| PARAM-11 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${(f)text}"]</code> | none | none |
| PARAM-12 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${foo:h}"]</code> | none | none |
| PARAM-13 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${foo:t}"]</code> | none | none |
| PARAM-14 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${path[1]}"]</code> | none | none |
| PARAM-15 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${#foo}"]</code> | none | none |
| PARAM-16 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- $path[1]"]</code> | none | none |
| PARAM-17 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- $arr[2,-1]"]</code> | none | none |
| PARAM-18 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${(@)arr}"]</code> | none | none |
| PARAM-19 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${foo:gs/a/b/}"]</code> | none | none |
| PARAM-20 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${(z)foo}"]</code> | none | none |
| PARAM-21 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${foo%%/*}"]</code> | none | none |
| PARAM-22 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${foo#*/}"]</code> | none | none |
| PARAM-23 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${+foo}"]</code> | none | none |
| PARAM-24 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${foo:?missing}"]</code> | none | none |
| PARAM-25 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${foo:=value}"]</code> | none | none |
| PARAM-26 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${(P)name}"]</code> | none | none |
| PARAM-27 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${(%):-%N}"]</code> | none | none |
| PARAM-28 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${foo[1,2]}"]</code> | none | none |
| PARAM-29 | zsh-parameter | valid | ok | uncertain | <code>["print -r -- ${foo:u} ${foo:l} ${foo:q}"]</code> | none | none |
| SUBST-01 | zsh-substitution | valid | ok | uncertain | <code>["git diff","cat &lt;(git diff)"]</code> | none | none |
| SUBST-02 | zsh-substitution | valid | ok | uncertain | <code>["git diff","cat =(git diff)"]</code> | none | none |
| SUBST-03 | zsh-substitution | valid | ok | uncertain | <code>["sort a.txt","sort b.txt","diff &lt;(sort a.txt) &lt;(sort b.txt)"]</code> | none | none |
| SUBST-04 | zsh-substitution | valid | ok | uncertain | <code>["git status","print -r -- $(git status)"]</code> | none | none |
| SUBST-05 | zsh-substitution | valid | ok | uncertain | <code>["git status","print -r -- `git status`"]</code> | none | none |
| SUBST-06 | zsh-substitution | valid | ok | uncertain | <code>["print -r -- $(&lt;file.txt)"]</code> | <code>["file.txt"]</code> | none |
| PRE-01 | zsh-precommand | valid | ok | uncertain | <code>["noglob git diff","git diff"]</code> | none | none |
| PRE-02 | zsh-precommand | valid | ok | uncertain | <code>["nocorrect noglob git diff","noglob git diff","git diff"]</code> | none | none |
| PRE-03 | zsh-precommand | valid | ok | uncertain | <code>["command git diff","git diff"]</code> | none | none |
| PRE-04 | zsh-precommand | valid | ok | uncertain | <code>["command -p git diff","git diff"]</code> | none | none |
| PRE-05 | zsh-precommand | valid | ok | uncertain | <code>["command -v git"]</code> | none | none |
| PRE-06 | zsh-precommand | valid | ok | uncertain | <code>["builtin cd .","cd ."]</code> | <code>["."]</code> | none |
| PRE-07 | zsh-precommand | valid | ok | uncertain | <code>["exec git diff","git diff"]</code> | none | none |
| PRE-08 | zsh-precommand | valid | ok | uncertain | <code>["env LANG=C git diff","git diff"]</code> | none | none |
| PRE-09 | zsh-precommand | valid | ok | uncertain | <code>["env -i git diff","git diff"]</code> | none | none |
| PRE-10 | zsh-precommand | valid | ok | uncertain | <code>["env --chdir . git diff","git diff"]</code> | none | none |
| PRE-11 | zsh-precommand | valid | ok | uncertain | <code>["env -S 'git diff'","git diff"]</code> | none | none |
| PRE-12 | zsh-precommand | valid | ok | uncertain | <code>["env -S \"$COMMAND\""]</code> | none | none |
| PRE-13 | zsh-precommand | valid | ok | uncertain | <code>["env -S 'MESSAGE=\"hello world\" git diff'","git diff"]</code> | none | none |
| PRE-14 | zsh-precommand | valid | ok | uncertain | <code>["time git diff","git diff"]</code> | none | none |
| PRE-15 | zsh-precommand | valid | ok | uncertain | <code>["time -p git diff","git diff"]</code> | none | none |
| PRE-16 | zsh-precommand | valid | ok | uncertain | <code>["=git diff","git diff"]</code> | none | none |
| PRE-17 | zsh-precommand | valid | ok | uncertain | <code>["git diff"]</code> | none | none |
| PRE-18 | zsh-precommand | valid | ok | uncertain | <code>["git diff"]</code> | none | none |
| PRE-19 | zsh-precommand | valid | ok | uncertain | <code>["env -- git diff","git diff"]</code> | none | none |
| PRE-20 | zsh-precommand | valid | ok | uncertain | <code>["env -u HOME git diff","git diff"]</code> | none | none |
| REDIR-01 | zsh-redirect | valid | ok | uncertain | <code>["print ok"]</code> | <code>["out.txt"]</code> | none |
| REDIR-02 | zsh-redirect | valid | ok | uncertain | <code>["print ok"]</code> | <code>["out.txt"]</code> | none |
| REDIR-03 | zsh-redirect | valid | ok | uncertain | <code>["print ok"]</code> | <code>["out.txt"]</code> | none |
| REDIR-04 | zsh-redirect | valid | ok | uncertain | <code>["print ok"]</code> | <code>["out.txt"]</code> | none |
| REDIR-05 | zsh-redirect | valid | ok | uncertain | <code>["print ok"]</code> | <code>["out.txt"]</code> | none |
| REDIR-06 | zsh-redirect | valid | ok | uncertain | <code>["print ok"]</code> | <code>["out.txt"]</code> | none |
| REDIR-07 | zsh-redirect | valid | ok | uncertain | <code>["print ok"]</code> | none | none |
| REDIR-08 | zsh-redirect | valid | ok | uncertain | <code>["print ok"]</code> | none | none |
| REDIR-09 | zsh-redirect | valid | ok | uncertain | <code>["print ok"]</code> | none | none |
| REDIR-10 | zsh-redirect | valid | ok | uncertain | <code>["print ok"]</code> | none | none |
| REDIR-11 | zsh-redirect | valid | ok | uncertain | <code>["cat"]</code> | none | none |
| REDIR-12 | zsh-redirect | valid | ok | uncertain | <code>["cat"]</code> | none | none |
| REDIR-13 | zsh-redirect | valid | error | uncertain | <code>["cat"]</code> | none | unsupported |
| REDIR-14 | zsh-redirect | valid | ok | uncertain | <code>["cat"]</code> | none | none |
| REDIR-15 | zsh-redirect | valid | ok | uncertain | <code>["git diff"]</code> | <code>["file"]</code> | none |
| REDIR-16 | zsh-redirect | valid | ok | uncertain | <code>["git diff"]</code> | none | none |
| REDIR-17 | zsh-redirect | valid | error | uncertain | <code>["cat"]</code> | none | unsupported |
| REDIR-18 | zsh-redirect | valid | ok | uncertain | <code>["cat","grep hi"]</code> | none | none |
| REDIR-19 | zsh-redirect | valid | ok | uncertain | <code>["cat"]</code> | <code>["input.txt"]</code> | none |
| LIST-01 | zsh-list | valid | ok | clean | <code>["print a","print b"]</code> | none | none |
| LIST-02 | zsh-list | valid | ok | uncertain | <code>["print a","print b"]</code> | none | none |
| LIST-03 | zsh-list | valid | ok | clean | <code>["print a","print b","print c"]</code> | none | none |
| LIST-04 | zsh-list | valid | ok | clean | <code>["a","b","c","d"]</code> | none | misclassified |
| LIST-05 | zsh-list | valid | ok | clean | <code>["print a","print b"]</code> | none | none |
| LIST-06 | zsh-list | valid | ok | uncertain | <code>["print a"]</code> | none | none |
| LIST-07 | zsh-list | valid | ok | uncertain | <code>["print a"]</code> | none | none |
| LIST-08 | zsh-list | valid | ok | clean | <code>["print a","print b"]</code> | none | none |
| LIST-09 | zsh-list | valid | ok | clean | <code>["print a","grep a"]</code> | none | none |
| LIST-10 | zsh-list | valid | ok | clean | <code>["a","b","c"]</code> | none | none |
| SYNTAX-01 | zsh-syntax | valid | error | uncertain | <code>["print -r -- \"$1\""]</code> | none | unsupported |
| SYNTAX-02 | zsh-syntax | valid | ok | uncertain | <code>["print -r -- hello"]</code> | none | none |
| SYNTAX-03 | zsh-syntax | valid | ok | uncertain | <code>["print yes"]</code> | none | none |
| SYNTAX-04 | zsh-syntax | valid | ok | uncertain | <code>["print yes","print no"]</code> | none | none |
| SYNTAX-05 | zsh-syntax | valid | ok | uncertain | <code>["print -- $f"]</code> | none | none |
| SYNTAX-06 | zsh-syntax | valid | error | uncertain | <code>[]</code> | none | unsupported, misclassified |
| SYNTAX-07 | zsh-syntax | valid | ok | uncertain | <code>["print -- $f"]</code> | none | none |
| SYNTAX-08 | zsh-syntax | valid | ok | uncertain | <code>["print hi"]</code> | none | none |
| SYNTAX-09 | zsh-syntax | valid | ok | uncertain | <code>["true","break"]</code> | none | none |
| SYNTAX-10 | zsh-syntax | valid | ok | uncertain | <code>["print go","print stop"]</code> | none | none |
| SYNTAX-11 | zsh-syntax | valid | ok | uncertain | <code>["print a","print b"]</code> | none | none |
| SYNTAX-12 | zsh-syntax | valid | ok | uncertain | <code>["print a","print b"]</code> | none | none |
| SYNTAX-13 | zsh-syntax | valid | ok | uncertain | <code>["git diff"]</code> | none | none |
| SYNTAX-14 | zsh-syntax | valid | ok | uncertain | <code>["print hi"]</code> | none | none |
| SYNTAX-15 | zsh-syntax | valid | ok | uncertain | <code>["print hi","foo"]</code> | none | none |
| SYNTAX-16 | zsh-syntax | valid | error | uncertain | <code>["foo print hi"]</code> | none | unsupported, misclassified |
| SYNTAX-17 | zsh-syntax | valid | ok | uncertain | <code>[]</code> | none | none |
| SYNTAX-18 | zsh-syntax | valid | ok | uncertain | <code>[]</code> | none | none |
| SYNTAX-19 | zsh-syntax | valid | ok | uncertain | <code>[]</code> | none | none |
| SYNTAX-20 | zsh-syntax | valid | ok | uncertain | <code>[]</code> | none | none |
| SYNTAX-21 | zsh-syntax | valid | ok | uncertain | <code>[]</code> | none | none |
| SYNTAX-22 | zsh-syntax | valid | ok | uncertain | <code>["typeset -a arr=(a b)"]</code> | none | none |
| SYNTAX-23 | zsh-syntax | valid | ok | uncertain | <code>["export FOO=bar"]</code> | none | none |
| SYNTAX-24 | zsh-syntax | valid | ok | uncertain | <code>["setopt nullglob"]</code> | none | none |
| SYNTAX-25 | zsh-syntax | valid | ok | uncertain | <code>["autoload -Uz compinit"]</code> | none | none |
| SYNTAX-26 | zsh-syntax | valid | ok | uncertain | <code>["alias -g L='&#124; less'"]</code> | none | none |
| SYNTAX-27 | zsh-syntax | valid | ok | uncertain | <code>["alias -g L='&#124; less'","print a L"]</code> | none | none |
| SYNTAX-28 | zsh-syntax | valid | ok | uncertain | <code>["print {a,b}"]</code> | none | none |
| SYNTAX-29 | zsh-syntax | valid | ok | uncertain | <code>["cp file{,.bak}"]</code> | none | none |
| SYNTAX-30 | zsh-syntax | valid | ok | uncertain | <code>["print -r -- $'a\\nb'"]</code> | none | none |
| SYNTAX-31 | zsh-syntax | valid | ok | uncertain | <code>["git status","print -r -- \"a $(git status) b\""]</code> | none | none |
| SYNTAX-32 | zsh-syntax | valid | ok | uncertain | <code>["print -r -- 'a $(git status) b'"]</code> | none | none |
| SYNTAX-33 | zsh-syntax | valid | ok | uncertain | <code>["print -r -- a\\ b"]</code> | none | none |
| SYNTAX-34 | zsh-syntax | valid | ok | uncertain | <code>["print -r -- ~ ~/project ~user"]</code> | none | none |
| SYNTAX-35 | zsh-syntax | valid | ok | uncertain | <code>[]</code> | none | none |
| SYNTAX-36 | zsh-syntax | valid | ok | uncertain | <code>["/bin/zsh -c 'print hello'"]</code> | <code>["/bin/zsh"]</code> | none |
| SYNTAX-37 | zsh-syntax | valid | ok | uncertain | <code>["/usr/bin/env zsh -c 'print hello'","zsh -c 'print hello'"]</code> | <code>["/usr/bin/env"]</code> | none |
| SYNTAX-38 | zsh-syntax | valid | ok | uncertain | <code>["bash -c 'print hello'"]</code> | none | none |
| SYNTAX-39 | zsh-syntax | valid | ok | uncertain | <code>["sh -c 'print hello'"]</code> | none | none |
| SYNTAX-40 | zsh-syntax | valid | ok | uncertain | <code>["source ./script.sh"]</code> | none | none |
| SYNTAX-41 | zsh-syntax | valid | ok | uncertain | <code>["eval \"git status\""]</code> | none | none |
| SYNTAX-42 | zsh-syntax | valid | ok | uncertain | <code>["trap 'rm -f tmp' EXIT"]</code> | none | none |
| SYNTAX-43 | zsh-syntax | valid | ok | clean | <code>["git status"]</code> | none | none |
| SYNTAX-44 | zsh-syntax | valid | ok | uncertain | <code>["git status --short"]</code> | none | none |
| SYNTAX-45 | zsh-syntax | valid | ok | clean | <code>["git status"]</code> | none | none |
| SYNTAX-46 | zsh-syntax | valid | ok | clean | <code>["./scripts/run.sh"]</code> | <code>["./scripts/run.sh"]</code> | none |
| SYNTAX-47 | zsh-syntax | valid | ok | uncertain | <code>["git diff"]</code> | none | none |
| INVALID-01 | invalid-input | invalid | error | uncertain | <code>["print"]</code> | none | none |
| INVALID-02 | invalid-input | invalid | error | uncertain | <code>["print \"unclosed"]</code> | none | none |
| INVALID-03 | invalid-input | invalid | error | uncertain | <code>["print"]</code> | none | none |
| INVALID-04 | invalid-input | invalid | error | uncertain | <code>["print"]</code> | none | none |
| INVALID-05 | invalid-input | invalid | error | uncertain | <code>["a","b"]</code> | none | none |
