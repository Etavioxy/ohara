# Managed Tool Catalog

## Toolset Browser

```lisp
(intent "Let the user understand which tool is registered, what it can affect, and why it may not be usable.")

(local-state
  (catalog (authorized-revision))
  (expanded (per-view node-identities))
  (selection nil)
  (query "")
  (detail-tab description))

(toolset-browser
  (catalog-filter (bind query) (search-name-path-description-and-traits))
  (case (catalog-status)
    (loading (show-loading))
    (empty (show-no-registered-tools))
    (unavailable (show-reason-and-offer-indexed-search-when-available))
    (failed (show-last-authorized-tree-and-retry))
    (ready (tree (mark-matching-field) (on :pointer-or-keyboard (expand-or-select-same-node)))))
  (if selection
    (detail
      (availability (show-missing-dependency-or-unknown-when-applicable))
      (tabs (bind detail-tab) description traits binding)
      (case detail-tab
        (description (show-registered-usage-effects-and-errors-or-missing-description))
        (traits (show-declared-access-and-effects))
        (binding (show-authorized-alias-and-guidance-or-missing-binding))))))

(on :catalog-revision-changed (clear-selection-if-node-no-longer-exists))
(invariant (selecting-expanding-and-searching-do-not-run-a-tool-or-grant-access))
```
