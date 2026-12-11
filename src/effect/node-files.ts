import { layer as nodeFileSystem } from "@effect/platform-node/NodeFileSystem"
import { layer as nodePath } from "@effect/platform-node/NodePath"
import { merge } from "effect/Layer"

export const nodeFiles = merge(nodeFileSystem, nodePath)
