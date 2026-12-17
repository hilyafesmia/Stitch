# Regression cases

Each folder here is a real stitch that once went wrong, added with:

```sh
npm run add-case path/to/stitch-debug-bundle.zip [case-name]
```

A case folder holds the original screenshots (`files/`) and `bundle.json`, whose plan was corrected
in the review screen before the bundle was saved. That corrected plan is the expected answer: every
`npm test` run checks that the engine produces the same order, shifts and gaps.
