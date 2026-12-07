---
type: tracking
last_updated: 2026-11-20
sources:
  - "[[wiki/sources/example-source]]"
---

# Sample Tracking Note

Short intro paragraph that mentions [[wiki/tracking/other-note|another note]].

## Deduplication window

Events are deduplicated within 48 hours of the first event carrying that event_id. Example Client Co asked about this.

## Code example

```js
# not a heading inside a code fence
fbq('track', 'Lead', {}, {eventID: 'abc'});
```
