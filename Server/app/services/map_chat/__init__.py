"""The live map chat (Plan/11 UI9): local Claude Code proposes plans for the editor.

protocol.py  the wire contract (mirror of Client/src/components/editor/chat/mapChatProtocol.ts)
status.py    is Claude Code installed / signed in / within its limits
cli.py       one turn = one Claude Code process (stream-json), or a recorded replay
mcp_server.py  the stdio MCP server Claude Code starts (stdlib only; relays to /api/map-chat/tool)
tools.py     WorldWatcher's tools (plan, editor query, sketch -> land, regions, names, assets)
storage.py   the chat folders on disk (pictures, masks, turn files)
session.py   WebSocket connections, running turns, the map_chat_sessions store
"""
