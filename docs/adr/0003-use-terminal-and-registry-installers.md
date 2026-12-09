# Use the interactive skills CLI and the BB registry

Skills Manager collects a project folder and skill source, then opens a visible BB terminal running `npx skills add <source>` in that project, adding `-g` for a global installation. The CLI owns skill selection, agent selection, and the choice between a link and a copy. The alternative registry flow uses BB's search and install operations, with BB choosing the destination.

A tracked skill can be updated in the terminal by name with an explicit project or global scope. Review update offers a file comparison and flags local edits before changes are applied. A skill without a known source can be connected to one, and a disabled installation defaults to review so the update preserves its disabled state.
