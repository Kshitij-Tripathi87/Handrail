# Slack app setup

Create a private Slack app for the customer workspace. Enable Socket Mode and issue an app-level token with `connections:write`. Add bot `chat:write` scope and install the app only in the private approval channel. Configure the workspace ID, channel ID, and at least two fixed Slack user IDs as approvers.

Set `SLACK_APP_TOKEN` and `SLACK_BOT_TOKEN` through the customer secret manager. Set `HANDRAIL_APPROVAL_SIGNING_KEY` to a separate randomly generated secret. Handrail signs proposal ID and preview digest into each action value. The callback also checks workspace, channel, actor allowlist, proposal expiry/state, unique action delivery, and digest equality.

The app posts the complete changed-column preview in Slack blocks. A proposal whose full diff cannot fit in Slack's block limits is rejected before it is stored. Two distinct configured users must approve. Rejection closes the proposal. Undo is a separate human action and is conditional on the changed columns still matching Handrail's post-image.
