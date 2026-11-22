# Trajectory Inspection

## Trajectory Inspector

```lisp
(intent "Follow one piece of evidence through parallel and recursive work without controlling that work.")

(local-state
  (root-run (from-containing-tab))
  (entry-execution (from-observed-execution-at-open))
  (reading (per-view-and-entry-execution range zoom left-edge vertical-position expanded-lanes order filters representation selection))
  (window (authorized-frame and-read-status)))

(inspector
  (navigation
    (on :zoom (choose-pointer-instant-or-visible-selected-instant-or-center)
      (change-scale-and-left-edge-keeping-focus-in-place))
    (on :pan (change-reading-position-only))
    (on :filter-order-or-expand (update-reading-options) (refresh-visible-set)))
  (case window.status
    (loading (show-loading))
    (no-executions (show-range-and-offer-widen))
    (no-marks (show-lanes-and-no-recorded-activity))
    (failed (show-retry-for-same-range) (render-last-authorized-frame-if-present))
    (truncated (render-authorized-frame) (offer-continue-window))
    (ready (render-authorized-frame)))
  (on :continue (append-authorized-records-without-moving-viewport-or-selection))
  (on :switch-representation (change-representation-without-changing-selection))
  (on :pointer-or-keyboard-select (set reading.selection recorded-lane-or-mark))
  (if (selected-mark-visible)
    (mark-detail (show-recorded-details)
      (on :open-source (open-authorized-text-or-probe-at-recorded-position)))
    (if (selection-outside-visible-set) (show-selection-hidden)))
  (on :cancel-selection (clear reading.selection)))

(define render-authorized-frame ()
  (if (text-requested-or-graphics-unavailable)
    (render-text-with-the-same-mark-identity-order-and-actions)
    (timeline (shared-time-axis nested-execution-lanes parallel-intervals event-marks)
      (unknown-time-slot) (open-intervals-for-missing-bounds)
      (lane-status waiting limited failed cancelled completed))))
(on :locate-from-text-or-probe
  (case (resolve-authorized-recorded-position)
    (readable (load-window-and-reveal-same-mark) (offer-to-clear-blocking-filter-if-needed))
    (unavailable (explain-without-jumping-to-a-nearby-mark))))
(on :record-confirmed-absent (clear-affected-selection))
(on :access-revoked (clear-affected-selection-detail-and-frame))
(invariant (inspection-does-not-retarget-or-control-execution))
```
