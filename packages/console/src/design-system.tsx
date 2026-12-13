/**
 * Design-system gallery (@veltab/console): every @veltab/ui shadcn
 * component with variants, sizes, disabled and loading states.
 * Theme is host-controlled when props are passed; otherwise the
 * gallery toggles the .dark class on <html> itself.
 */
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@veltab/ui/components/ui/alert-dialog";
import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
} from "@veltab/ui/components/ui/avatar";
import { Badge } from "@veltab/ui/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@veltab/ui/components/ui/breadcrumb";
import { Button } from "@veltab/ui/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@veltab/ui/components/ui/card";
import { Checkbox } from "@veltab/ui/components/ui/checkbox";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@veltab/ui/components/ui/command";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@veltab/ui/components/ui/context-menu";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@veltab/ui/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@veltab/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@veltab/ui/components/ui/empty";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSeparator,
  FieldSet,
  FieldTitle,
} from "@veltab/ui/components/ui/field";
import { Input } from "@veltab/ui/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
  InputGroupTextarea,
} from "@veltab/ui/components/ui/input-group";
import { Kbd, KbdGroup } from "@veltab/ui/components/ui/kbd";
import { Label } from "@veltab/ui/components/ui/label";
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@veltab/ui/components/ui/pagination";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@veltab/ui/components/ui/popover";
import { Progress } from "@veltab/ui/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@veltab/ui/components/ui/radio-group";
import { ScrollArea } from "@veltab/ui/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@veltab/ui/components/ui/select";
import { Separator } from "@veltab/ui/components/ui/separator";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@veltab/ui/components/ui/sheet";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
} from "@veltab/ui/components/ui/sidebar";
import { Skeleton } from "@veltab/ui/components/ui/skeleton";
import { Slider } from "@veltab/ui/components/ui/slider";
import { Toaster } from "@veltab/ui/components/ui/sonner";
import { Switch } from "@veltab/ui/components/ui/switch";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@veltab/ui/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@veltab/ui/components/ui/tabs";
import { Textarea } from "@veltab/ui/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@veltab/ui/components/ui/tooltip";
import {
  Check,
  Globe,
  Loader2,
  Monitor,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
  Trash2,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { messages, type Locale } from "./i18n/index";
import { PageHeader } from "./page-header";

function Section({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="font-mono text-sm">{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-3">
        {children}
      </CardContent>
    </Card>
  );
}

export function DesignSystemGallery({
  locale,
  theme: themeProp,
  onThemeChange,
}: {
  locale: Locale;
  theme?: "dark" | "light";
  onThemeChange?: (theme: "dark" | "light") => void;
}) {
  const t = messages(locale);
  const [classTheme, setClassTheme] = useState<"dark" | "light">(() =>
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark")
      ? "dark"
      : "light",
  );
  const theme = themeProp ?? classTheme;
  useEffect(() => {
    if (themeProp) return;
    document.documentElement.classList.remove("dark", "light");
    document.documentElement.classList.add(classTheme);
  }, [classTheme, themeProp]);
  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    if (onThemeChange) onThemeChange(next);
    else setClassTheme(next);
  };
  const [slider, setSlider] = useState([40]);
  const [progress, setProgress] = useState(40);
  const [checked, setChecked] = useState(true);
  const [switched, setSwitched] = useState(true);
  const [radio, setRadio] = useState("a");

  return (
    <TooltipProvider>
      <section>
        <PageHeader title={t.designSystem} sub={
          <p className="mt-1 text-[13px] text-muted-foreground">
            {t.designSystemHint}
          </p>
        }>
          <Button type="button" variant="outline" onClick={toggleTheme}>
            {theme === "dark" ? <Sun /> : <Moon />} {t.theme}
          </Button>
        </PageHeader>

        <div className="grid items-start gap-4 lg:grid-cols-2">
          <Section title={`Button · ${t.dsVariants}`}>
            <Button>default</Button>
            <Button variant="outline">outline</Button>
            <Button variant="secondary">secondary</Button>
            <Button variant="ghost">ghost</Button>
            <Button variant="destructive">destructive</Button>
            <Button variant="link">link</Button>
          </Section>
          <Section title={`Button · ${t.dsSizes} / ${t.dsStates}`}>
            <Button size="xs">xs</Button>
            <Button size="sm">sm</Button>
            <Button>default</Button>
            <Button size="lg">lg</Button>
            <Button size="icon" aria-label="icon">
              <Plus />
            </Button>
            <Button size="icon-sm" aria-label="icon-sm">
              <Plus />
            </Button>
            <Button disabled>{t.dsDisabled}</Button>
            <Button disabled>
              <Loader2 className="animate-spin" /> {t.loading}
            </Button>
          </Section>

          <Section title="Badge">
            <Badge>default</Badge>
            <Badge variant="secondary">secondary</Badge>
            <Badge variant="outline">outline</Badge>
            <Badge variant="destructive">destructive</Badge>
            <Badge variant="ghost">ghost</Badge>
            <Badge variant="link">link</Badge>
          </Section>
          <Section title="Avatar">
            <Avatar>
              <AvatarFallback>VT</AvatarFallback>
              <AvatarBadge />
            </Avatar>
            <AvatarGroup>
              <Avatar>
                <AvatarFallback>A</AvatarFallback>
              </Avatar>
              <Avatar>
                <AvatarFallback>B</AvatarFallback>
              </Avatar>
              <AvatarGroupCount>+3</AvatarGroupCount>
            </AvatarGroup>
          </Section>

          <Section title="Input / Textarea / Label">
            <div className="grid w-full gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="ds-input">{t.name}</Label>
                <Input id="ds-input" placeholder="us-shop-01" />
              </div>
              <Input disabled placeholder={t.dsDisabled} />
              <Input aria-invalid placeholder="aria-invalid" />
              <Textarea placeholder={t.tagsHint} />
              <Textarea disabled placeholder={t.dsDisabled} />
            </div>
          </Section>
          <Section title="InputGroup">
            <div className="grid w-full gap-3">
              <InputGroup>
                <InputGroupAddon>
                  <Search />
                </InputGroupAddon>
                <InputGroupInput placeholder={t.searchPlaceholder} />
                <InputGroupAddon align="inline-end">
                  <Kbd>⌘K</Kbd>
                </InputGroupAddon>
              </InputGroup>
              <InputGroup>
                <InputGroupAddon>
                  <InputGroupText>https://</InputGroupText>
                </InputGroupAddon>
                <InputGroupInput placeholder="example.com" />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton>{t.copy}</InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
              <InputGroup>
                <InputGroupTextarea placeholder={t.tagsHint} />
                <InputGroupAddon align="block-end">
                  <InputGroupButton size="sm">{t.save}</InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
            </div>
          </Section>

          <Section title="Checkbox / Switch / RadioGroup">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={checked}
                onCheckedChange={(v) => setChecked(v === true)}
              />
              {t.startImmediately}
            </label>
            <Checkbox disabled aria-label={t.dsDisabled} />
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={switched} onCheckedChange={setSwitched} />
              {t.theme}
            </label>
            <Switch disabled aria-label={t.dsDisabled} />
            <RadioGroup value={radio} onValueChange={setRadio}>
              {["a", "b"].map((value) => (
                <label key={value} className="flex items-center gap-2 text-sm">
                  <RadioGroupItem value={value} /> {value}
                </label>
              ))}
              <label className="flex items-center gap-2 text-sm">
                <RadioGroupItem value="c" disabled /> {t.dsDisabled}
              </label>
            </RadioGroup>
          </Section>
          <Section title="Select">
            <Select defaultValue="windows">
              <SelectTrigger className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectLabel>{t.platformLabel}</SelectLabel>
                  <SelectItem value="windows">Windows</SelectItem>
                  <SelectItem value="macos">macOS</SelectItem>
                  <SelectItem value="linux">Linux</SelectItem>
                </SelectGroup>
                <SelectSeparator />
                <SelectItem value="disabled" disabled>
                  {t.dsDisabled}
                </SelectItem>
              </SelectContent>
            </Select>
            <Select disabled>
              <SelectTrigger className="w-44">
                <SelectValue placeholder={t.dsDisabled} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="x">x</SelectItem>
              </SelectContent>
            </Select>
          </Section>

          <Section title="Tabs">
            <Tabs defaultValue="one" className="w-full">
              <TabsList>
                <TabsTrigger value="one">{t.browsers}</TabsTrigger>
                <TabsTrigger value="two">{t.snapshots}</TabsTrigger>
                <TabsTrigger value="three" disabled>
                  {t.dsDisabled}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="one" className="pt-3 text-sm">
                {t.browsers}
              </TabsContent>
              <TabsContent value="two" className="pt-3 text-sm">
                {t.snapshots}
              </TabsContent>
            </Tabs>
            <Tabs defaultValue="one">
              <TabsList variant="line">
                <TabsTrigger value="one">{t.all}</TabsTrigger>
                <TabsTrigger value="two">{t.running}</TabsTrigger>
              </TabsList>
            </Tabs>
          </Section>
          <Section title="Breadcrumb / Kbd / Separator">
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem>
                  <BreadcrumbLink href="#">{t.browsers}</BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbEllipsis />
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbPage>us-shop-01</BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
            <KbdGroup>
              <Kbd>⌘</Kbd>
              <Kbd>K</Kbd>
            </KbdGroup>
            <Separator className="w-full" />
            <span className="text-sm">A</span>
            <Separator orientation="vertical" className="h-6" />
            <span className="text-sm">B</span>
          </Section>

          <Section title="Card">
            <Card className="w-full">
              <CardHeader>
                <CardTitle>us-shop-01</CardTitle>
                <CardDescription>
                  {t.timezone} · {t.language}
                </CardDescription>
                <CardAction>
                  <Button size="sm" variant="outline">
                    {t.watch}
                  </Button>
                </CardAction>
              </CardHeader>
              <CardContent className="font-mono text-xs text-muted-foreground">
                socks5://host:1080 · America/New_York · en-US
              </CardContent>
              <CardFooter className="gap-2">
                <Button size="sm">{t.takeover}</Button>
                <Button size="sm" variant="destructive">
                  {t.stop}
                </Button>
              </CardFooter>
            </Card>
          </Section>
          <Section title="Table">
            <Table>
              <TableCaption>{t.browsers}</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t.name}</TableHead>
                  <TableHead>{t.statusInfo}</TableHead>
                  <TableHead className="text-right">{t.action}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow>
                  <TableCell className="font-mono">us-shop-01</TableCell>
                  <TableCell>{t.running}</TableCell>
                  <TableCell className="text-right">{t.watch}</TableCell>
                </TableRow>
                <TableRow>
                  <TableCell className="font-mono">eu-shop-02</TableCell>
                  <TableCell>{t.stopped}</TableCell>
                  <TableCell className="text-right">{t.start}</TableCell>
                </TableRow>
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={3}>2</TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          </Section>

          <Section title="Dialog / AlertDialog / Sheet / Popover">
            <Dialog>
              <DialogTrigger asChild>
                <Button variant="outline">Dialog</Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>{t.newBrowser}</DialogTitle>
                  <DialogDescription>{t.emptyHint}</DialogDescription>
                </DialogHeader>
                <Input placeholder="us-shop-01" />
                <DialogFooter>
                  <DialogClose asChild>
                    <Button variant="ghost">{t.cancel}</Button>
                  </DialogClose>
                  <Button>{t.create}</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="destructive">AlertDialog</Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {t.confirmDeleteProfile("us-shop-01")}
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    {t.deleteProfileBody}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{t.cancel}</AlertDialogCancel>
                  <AlertDialogAction>{t.delete}</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
            <Sheet>
              <SheetTrigger asChild>
                <Button variant="outline">Sheet</Button>
              </SheetTrigger>
              <SheetContent>
                <SheetHeader>
                  <SheetTitle>{t.browserSettings}</SheetTitle>
                  <SheetDescription>{t.stopFirstHint}</SheetDescription>
                </SheetHeader>
                <div className="px-4">
                  <Input placeholder="us-shop-01" />
                </div>
                <SheetFooter>
                  <SheetClose asChild>
                    <Button>{t.save}</Button>
                  </SheetClose>
                </SheetFooter>
              </SheetContent>
            </Sheet>
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline">Popover</Button>
              </PopoverTrigger>
              <PopoverContent>
                <PopoverHeader>
                  <PopoverTitle>{t.connection}</PopoverTitle>
                  <PopoverDescription>{t.mcpHint}</PopoverDescription>
                </PopoverHeader>
              </PopoverContent>
            </Popover>
          </Section>
          <Section title="DropdownMenu / ContextMenu / Tooltip">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline">DropdownMenu</Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuLabel>{t.more}</DropdownMenuLabel>
                <DropdownMenuItem>
                  {t.clone}
                  <DropdownMenuShortcut>⌘D</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuCheckboxItem checked>
                  {t.running}
                </DropdownMenuCheckboxItem>
                <DropdownMenuRadioGroup value="a">
                  <DropdownMenuRadioItem value="a">A</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    {t.switchLanguageLabel}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuItem>English</DropdownMenuItem>
                    <DropdownMenuItem>简体中文</DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive">
                  <Trash2 /> {t.delete}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <ContextMenu>
              <ContextMenuTrigger className="flex h-16 w-44 items-center justify-center rounded-lg border border-dashed border-border text-sm text-muted-foreground">
                ContextMenu
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuLabel>{t.more}</ContextMenuLabel>
                <ContextMenuItem>
                  {t.watch}
                  <ContextMenuShortcut>⌘W</ContextMenuShortcut>
                </ContextMenuItem>
                <ContextMenuCheckboxItem checked>
                  {t.running}
                </ContextMenuCheckboxItem>
                <ContextMenuRadioGroup value="a">
                  <ContextMenuRadioItem value="a">A</ContextMenuRadioItem>
                </ContextMenuRadioGroup>
                <ContextMenuSub>
                  <ContextMenuSubTrigger>{t.snapshots}</ContextMenuSubTrigger>
                  <ContextMenuSubContent>
                    <ContextMenuItem>{t.newSnapshot}</ContextMenuItem>
                  </ContextMenuSubContent>
                </ContextMenuSub>
                <ContextMenuSeparator />
                <ContextMenuItem variant="destructive">
                  {t.delete}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="outline">Tooltip</Button>
              </TooltipTrigger>
              <TooltipContent>{t.watch}</TooltipContent>
            </Tooltip>
          </Section>

          <Section title="Command">
            <Command className="w-full rounded-lg border border-border">
              <CommandInput placeholder={t.commandPlaceholder} />
              <CommandList>
                <CommandEmpty>{t.noMatch}</CommandEmpty>
                <CommandGroup heading={t.commandPages}>
                  <CommandItem>
                    <Globe /> {t.browsers}
                    <CommandShortcut>⌘1</CommandShortcut>
                  </CommandItem>
                  <CommandItem>
                    <Plus /> {t.newBrowser}
                  </CommandItem>
                </CommandGroup>
                <CommandSeparator />
                <CommandGroup heading={t.commandBrowsers}>
                  <CommandItem>
                    <Monitor /> <span className="font-mono">us-shop-01</span>
                    <Check className="ml-auto" />
                  </CommandItem>
                </CommandGroup>
              </CommandList>
            </Command>
          </Section>
          <Section title="Field">
            <FieldSet className="w-full">
              <FieldLegend>{t.browserSettings}</FieldLegend>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="ds-field-name">{t.name}</FieldLabel>
                  <Input id="ds-field-name" placeholder="us-shop-01" />
                  <FieldDescription>{t.tagsHint}</FieldDescription>
                </Field>
                <Field data-invalid>
                  <FieldLabel htmlFor="ds-field-invalid">
                    {t.name}
                  </FieldLabel>
                  <Input id="ds-field-invalid" aria-invalid />
                  <FieldError>{t.nameRequired}</FieldError>
                </Field>
                <FieldSeparator />
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldTitle>{t.startImmediately}</FieldTitle>
                    <FieldDescription>{t.emptyHint}</FieldDescription>
                  </FieldContent>
                  <Switch defaultChecked />
                </Field>
              </FieldGroup>
            </FieldSet>
          </Section>

          <Section title="Empty">
            <Empty className="w-full border border-border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Monitor />
                </EmptyMedia>
                <EmptyTitle>{t.noProfilesTitle}</EmptyTitle>
                <EmptyDescription>{t.noProfilesDesc}</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button>
                  <Plus /> {t.newBrowser}
                </Button>
              </EmptyContent>
            </Empty>
          </Section>
          <Section title="Pagination / Progress / Slider">
            <div className="grid w-full gap-4">
              <Pagination>
                <PaginationContent>
                  <PaginationItem>
                    <PaginationPrevious href="#" />
                  </PaginationItem>
                  <PaginationItem>
                    <PaginationLink href="#" isActive>
                      1
                    </PaginationLink>
                  </PaginationItem>
                  <PaginationItem>
                    <PaginationLink href="#">2</PaginationLink>
                  </PaginationItem>
                  <PaginationItem>
                    <PaginationEllipsis />
                  </PaginationItem>
                  <PaginationItem>
                    <PaginationNext href="#" />
                  </PaginationItem>
                </PaginationContent>
              </Pagination>
              <div className="flex items-center gap-3">
                <Progress value={progress} className="flex-1" />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setProgress((v) => (v + 20) % 120)}
                >
                  {progress}%
                </Button>
              </div>
              <Slider
                value={slider}
                onValueChange={setSlider}
                max={100}
                step={1}
              />
              <Slider defaultValue={[20]} disabled />
            </div>
          </Section>

          <Section title="Skeleton / ScrollArea">
            <div className="grid w-full gap-3">
              <div className="flex items-center gap-3">
                <Skeleton className="size-10 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-4 w-1/3" />
                </div>
              </div>
              <ScrollArea className="h-28 rounded-lg border border-border p-3">
                <div className="space-y-2 font-mono text-xs">
                  {Array.from({ length: 12 }, (_, i) => (
                    <p key={i}>
                      browser-{String(i + 1).padStart(2, "0")} ·{" "}
                      {i % 2 ? t.running : t.stopped}
                    </p>
                  ))}
                </div>
              </ScrollArea>
            </div>
          </Section>
          <Section title="Sonner">
            <Button
              variant="outline"
              onClick={() => toast.success(t.saved)}
            >
              success
            </Button>
            <Button
              variant="outline"
              onClick={() => toast.error(t.actionFailed)}
            >
              error
            </Button>
            <Button
              variant="outline"
              onClick={() => toast.info(t.controlAcquired)}
            >
              info
            </Button>
            <Toaster theme={theme} position="bottom-right" />
          </Section>

          <div className="lg:col-span-2">
            <Section title="Sidebar">
              <SidebarProvider className="min-h-0 w-full overflow-hidden rounded-xl border border-border">
                <Sidebar collapsible="none" className="h-72 w-52 shrink-0">
                  <SidebarHeader>
                    <SidebarInput placeholder={t.searchPlaceholder} />
                  </SidebarHeader>
                  <SidebarContent>
                    <SidebarGroup>
                      <SidebarGroupLabel>{t.browsers}</SidebarGroupLabel>
                      <SidebarGroupContent>
                        <SidebarMenu>
                          <SidebarMenuItem>
                            <SidebarMenuButton isActive>
                              <Globe /> <span>{t.browsers}</span>
                            </SidebarMenuButton>
                            <SidebarMenuBadge>3</SidebarMenuBadge>
                            <SidebarMenuSub>
                              <SidebarMenuSubItem>
                                <SidebarMenuSubButton href="#">
                                  us-shop-01
                                </SidebarMenuSubButton>
                              </SidebarMenuSubItem>
                            </SidebarMenuSub>
                          </SidebarMenuItem>
                          <SidebarMenuItem>
                            <SidebarMenuButton>
                              <Settings /> <span>{t.browserSettings}</span>
                            </SidebarMenuButton>
                          </SidebarMenuItem>
                          <SidebarMenuSkeleton />
                        </SidebarMenu>
                      </SidebarGroupContent>
                    </SidebarGroup>
                  </SidebarContent>
                  <SidebarSeparator />
                  <SidebarFooter>
                    <SidebarMenuButton>
                      <Avatar className="size-6">
                        <AvatarFallback className="text-[10px]">
                          VT
                        </AvatarFallback>
                      </Avatar>
                      <span>Veltab</span>
                    </SidebarMenuButton>
                  </SidebarFooter>
                  <SidebarRail />
                </Sidebar>
                <SidebarInset className="min-w-0 p-4">
                  <SidebarTrigger aria-label={t.menu} />
                  <p className="mt-3 text-sm text-muted-foreground">
                    {t.designSystemHint}
                  </p>
                </SidebarInset>
              </SidebarProvider>
            </Section>
          </div>
        </div>
      </section>
    </TooltipProvider>
  );
}
