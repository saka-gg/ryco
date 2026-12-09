# Thread titles

When you send the first message of a new thread, the node names the thread: the **Text generation
model** of your provider settings reads the message and its attachment names and suggests a short
title. A title you set yourself is never replaced.

## Title length

**Generated title length** in Settings > Chat sets the most words a generated title may have,
from 3 to 8 (default 6). The node asks the model for a title of that length and cuts a longer
answer to it. It is a machine setting, shared across your devices like the other shared settings,
and changes only titles generated after it is set.

## Regenerate title

**Regenerate title**, next to **Rename** in a thread's menu, asks for a new title for a thread
that has moved on from its first message. The model reads the first message and the latest few,
and the new title follows the same model and length setting as a first-turn title. The item reads
**Regenerating title…** while it runs, and a failure shows a notice.

You can bind it to a key with the `thread.regenerateTitle` command in Settings > Keybindings (it has
no default key); it regenerates the title of the open thread.

A thread regenerates one title at a time. If you rename the thread while a new title is being
generated, your name stays and the generated one is dropped.
