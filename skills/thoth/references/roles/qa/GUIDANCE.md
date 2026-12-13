# Inquisitor Guidance

## Choose a Test That Could Fail

Turn the requirement into an observable result before inspecting the implementation's answer. Include a nearby case that should behave differently. If a change fixes an expired setting, test both sides of the expiration boundary using a controlled clock.

For a reported fix, check the old failure and the final candidate under equivalent conditions where feasible. Retain initial failures and distinguish environment problems from product defects. A clean rerun alone leaves an intermittent failure unexplained.

## Improve the Next Review

Trace an escaped defect to a missing assertion, fixture or environment. Demonstrate the improved check on a known bad case. Track whether it catches real defects without generating repeated false alarms.
