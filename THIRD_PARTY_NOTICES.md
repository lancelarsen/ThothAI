# Third-Party Notices

Thoth is licensed under its [MIT license](LICENSE). Third-party works retain their own notices and terms. This inventory describes the inspected sources; it does not establish complete attribution or release clearance.

## Adapted and Referenced Work

Thoth's writing skill adapts Humanizer. Its [adjacent notice](skills/thoth-humanize/LICENSE.txt) remains in place. The context-continuity procedure is informed by Context Engineering Agent Skills; its MIT notice is included conservatively for attribution. Shared methods alone do not establish copied expression.

| Work | Relationship and Limits | Retained Notice |
| --- | --- | --- |
| [humanizer](https://github.com/blader/humanizer) | Adapted writing skill; adjacent Thoth Humanizer notice remains in place. Inspected revision: `a32f24407364c74c812b43c15926d638bee1e072`. | [Exact Notice](release/licenses/humanizer.txt) |
| [context-engineering](https://github.com/muratcankoylan/Agent-Skills-for-Context-Engineering) | Context continuity is informed by upstream methods; copying of protected expression is not inferred. Inspected revision: `d9202c76d6dc8351e648badb576a6e9b5aae1e7f`. | [Exact Notice](release/licenses/context-engineering.txt) |
| [perini](https://gist.github.com/dperini/729294) | ajv-formats credits URL expression; exact incorporated revision unknown. Inspected revision: `2792946bae13907d67b0f8179b2e45c4bf554d00`. | [Exact Notice](release/licenses/perini.txt) |
| [is-base64](https://github.com/miguelmota/is-base64) | ajv-formats citation; exact incorporated revision unknown. Inspected revision: `d50ec27f0eb22b74c7c04c3374713d88b75d778a`. | [Exact Notice](release/licenses/is-base64.txt) |
| [is-my-json-valid](https://github.com/mafintosh/is-my-json-valid) | ajv-formats citation; exact incorporated revision unknown. Inspected revision: `6465b114a30e8d497df07e1f38d403c7f6c9b346`. | [Exact Notice](release/licenses/is-my-json-valid.txt) |
| [jsen](https://github.com/bugventure/jsen) | ajv-formats credits jsen for its fast email expression; inspected source matches after declared ASCII case-range/slash normalization. Exact incorporated revision remains unknown. Inspected revision: `9fb8d6f4bd45617aa2f0c243c160e2887af4fcd5`. | [Exact Notice](release/licenses/jsen.txt) |
| [json-schema](https://github.com/json-schema-org/json-schema-spec) | Full later AFL/BSD clarification retained. All 17 installed specification JSON files have identical lib/dist copies. Fourteen match pinned historical specification JSON structurally; draft-06 and two 2019-09 vocabulary files differ at recorded locations and match published Ajv source exactly. Original incorporation revisions and adjustment provenance remain unestablished. Inspected revision: `51326f80900357fe3069beb4f5f575db24c1b9a7`. | [Exact Notice](release/licenses/json-schema.txt) |
| [gary-court](https://github.com/fastify/fast-uri) | Exact embedded Gary Court notice retained from matching fast-uri test source. The test file was introduced by [fast-uri commit 9bb2904](https://github.com/fastify/fast-uri/commit/9bb290455e7ad640a33961224c1f77b2cd93f214); the original URI.js revision used remains unknown. Separate terms from fast-uri root BSD notice. Inspected revision: `0def70338a0fa2f12a10c83ae8eafc2139ae9a07`. | [Exact Notice](release/licenses/gary-court.txt) |

## Production Dependencies

These seven packages are resolved production dependencies installed alongside Thoth. They are not described as bundled into its tarball. The checker compares their measured identities and local notice bytes. Metadata alone does not resolve nested-source attribution.

| Package | Version | Declared License | Retained Notice |
| --- | --- | --- | --- |
| [ajv](https://www.npmjs.com/package/ajv/v/8.20.0) | 8.20.0 | MIT | [Exact Notice](release/licenses/dependency-ajv.txt) |
| [ajv-formats](https://www.npmjs.com/package/ajv-formats/v/3.0.1) | 3.0.1 | MIT | [Exact Notice](release/licenses/dependency-ajv-formats.txt) |
| [fast-deep-equal](https://www.npmjs.com/package/fast-deep-equal/v/3.1.3) | 3.1.3 | MIT | [Exact Notice](release/licenses/dependency-fast-deep-equal.txt) |
| [fast-uri](https://www.npmjs.com/package/fast-uri/v/3.1.9) | 3.1.9 | BSD-3-Clause | [Exact Notice](release/licenses/dependency-fast-uri.txt) |
| [ignore](https://www.npmjs.com/package/ignore/v/7.0.16) | 7.0.16 | MIT | [Exact Notice](release/licenses/dependency-ignore.txt) |
| [json-schema-traverse](https://www.npmjs.com/package/json-schema-traverse/v/1.0.0) | 1.0.0 | MIT | [Exact Notice](release/licenses/dependency-json-schema-traverse.txt) |
| [require-from-string](https://www.npmjs.com/package/require-from-string/v/2.0.2) | 2.0.2 | MIT | [Exact Notice](release/licenses/dependency-require-from-string.txt) |

## Unresolved Attribution

- Perini, is-base64, is-my-json-valid, and jsen notice sources are pinned inspected revisions; exact revisions incorporated into ajv-formats have not been established.
- JSON Schema LICENSE is a later explicit clarification. File-level JSON mapping is recorded, but original incorporation revisions and the origin of three adjusted schemas remain unestablished; JavaScript loaders are outside that comparison.
- ajv-formats credits an optimized IPv4 expression to Regular Expressions Cookbook by Jan Goyvaerts and Steven Levithan, O'Reilly, 2009, chapter 7.16. Publisher code-use guidance is available; exact adaptation history remains unknown. This is not an MIT attribution or a release-clearance determination.
- The email expression has matching historical jsen, Stack Overflow and W3C source evidence. Stack Overflow revision 6 (2013-09-24) records CC BY-SA 3.0, while dated W3C document-use terms are distinct. The historical source selected for incorporation and applicable terms remain unresolved; jsen's MIT notice does not settle that upstream question.
- Ajv credits Jeff Roberson's JMRware URI expression with adaptations. Applicable permission was not established in the inspected article, site home or linked script. This does not establish that permission is absent elsewhere; source credit alone is not permission clearance.
- Context-continuity is declared informed-by; copying of protected expression and a legal requirement are not inferred from shared methods.
- The Gary Court embedded notice is separate from fast-uri root LICENSE. The pinned fast-uri introduction commit identifies when that test file was added, not the original URI.js revision used.
- Exact installed dependency notices are retained; no fresh package download, full registry tarball comparison, public-release clearance, or license legal determination was performed.

Source guidance and historical references: [Cookbook chapter 7.16](https://www.oreilly.com/library/view/regular-expressions-cookbook/9780596802837/ch07s16.html), [publisher code-use guidance](https://www.oreilly.com/library/view/regular-expressions-cookbook/9780596802837/pr02s06.html), [initial jsen formats source](https://github.com/bugventure/jsen/blob/58e94044083645cdb306176507981302c54c4296/lib/formats.js), [Stack Overflow revision history](https://stackoverflow.com/posts/8829363/revisions), [dated W3C forms recommendation](https://www.w3.org/TR/2014/REC-html5-20141028/forms.html#valid-e-mail-address), [W3C 2002 document-use terms](https://www.w3.org/copyright/document-license-2002/), and [JMRware URI article](https://jmrware.com/articles/2009/uri_regexp/URI_regex.html). These references do not replace retained exact notices or establish the unresolved historical permission basis.

The [machine-readable inventory](release/notices.json) binds the retained notice bytes and affected Thoth assets. A passing mechanical check leaves the questions above open. Independently installed user skills are outside this package inventory. No upstream benchmark is represented as a Thoth result.
