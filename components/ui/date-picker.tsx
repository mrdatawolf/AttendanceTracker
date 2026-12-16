"use client"

import * as React from "react"
import { format } from "date-fns"
import { Calendar as CalendarIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"

interface DatePickerProps {
  date?: Date;
  setDate: (date?: Date) => void;
  invalid?: boolean;
  className?: string;
  disabled?: boolean;
}

export function DatePicker({ date, setDate, invalid, className, disabled }: DatePickerProps) {
  const currentYear = new Date().getFullYear();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant={"outline"}
          disabled={disabled}
          className={cn(
            "w-[280px] justify-start text-left font-normal whitespace-nowrap",
            !date && "text-muted-foreground",
            invalid && "ring-2 ring-red-500 animate-pulse",
            className
          )}
        >
          <CalendarIcon className="mr-2 h-4 w-4" />
          {date ? format(date, "PPP") : <span>Pick a date</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0">
        <Calendar
          mode="single"
          selected={date}
          onSelect={setDate}
          autoFocus
          captionLayout="dropdown"
          startMonth={new Date(currentYear - 5, 0)}
          endMonth={new Date(currentYear + 5, 11)}
          classNames={{
            caption_label: "hidden",
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
