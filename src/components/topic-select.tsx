import { ChevronDown } from "lucide-react"
import type { ComponentProps } from "react"
import { childrenOf } from "@/lib/arrange"
import { store } from "@/sync/client"
import type { Topic } from "../../shared/protocol.ts"

/** Every topic that can have questions, under the area it belongs to. */
export function TopicSelect({ area, ...props }: ComponentProps<"select"> & { area: Topic | null }) {
  const areas = childrenOf(store.topics, null)
  // Start with the area they came from, but let them change their mind without leaving the form.
  const ordered = area ? [area, ...areas.filter((other) => other.id !== area.id)] : areas
  return (
    <span className="topic-select">
      <select {...props}>
        <option value="" disabled>
          {area ? "Pick a subtopic" : "Pick a topic"}
        </option>
        {ordered.map((group) => (
          <optgroup key={group.id} label={group.name}>
            {childrenOf(store.topics, group.id).map((topic) => (
              <option key={topic.id} value={topic.id}>
                {topic.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <ChevronDown aria-hidden />
    </span>
  )
}

/** Questions belong to the topics at the bottom of the tree. */
export function leafTopic(id: string): string {
  return store.topics.has(id) && childrenOf(store.topics, id).length === 0 ? id : ""
}
