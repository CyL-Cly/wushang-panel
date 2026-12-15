import { Oauth2RequestType, getOauth2RedirectURL } from "@/api/oauth2"
import { Logo } from "@/components/brand"
import { Button } from "@/components/ui/button"
import {
    Form,
    FormControl,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from "@/components/ui/form"
import { OAuthProviderIcon } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { useAuth } from "@/hooks/useAuth"
import useSetting from "@/hooks/useSetting"
import { zodResolver } from "@hookform/resolvers/zod"
import i18next from "i18next"
import { useEffect, useState } from "react"
import { checkMyWeb } from "../../../frontend-shared/myweb"
import { useForm } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { z } from "zod"

const formSchema = z.object({
    username: z.string().min(2, {
        message: i18next.t("Results.UsernameMin", { number: 2 }),
    }),
    password: z.string().min(1, {
        message: i18next.t("Results.PasswordRequired"),
    }),
})

function Login() {
    const { login, loginOauth2 } = useAuth()
    const { data: settingData } = useSetting()
    const [myWeb, setMyWeb] = useState(false)
    const denied = new URLSearchParams(window.location.search).get("myweb") === "denied"

    useEffect(() => {
        const oauth2 = new URLSearchParams(window.location.search).get("oauth2")
        if (oauth2) {
            loginOauth2()
            return
        }
        if (denied) {
            setMyWeb(true)
            return
        }
        return checkMyWeb((result) => {
            if (result === "authenticated") window.location.replace("/")
            else setMyWeb(result !== "disabled")
        })
    }, [loginOauth2, denied])

    const form = useForm<z.infer<typeof formSchema>>({
        resolver: zodResolver(formSchema),
        defaultValues: {
            username: "",
            password: "",
        },
    })

    function onSubmit(values: z.infer<typeof formSchema>) {
        login(values.username, values.password)
    }

    async function loginWith(provider: string) {
        try {
            const redirectUrl = await getOauth2RedirectURL(provider, Oauth2RequestType.LOGIN)
            window.location.assign(redirectUrl.redirect!)
        } catch (error: any) {
            toast.error(error.message)
        }
    }

    const { t } = useTranslation()

    return (
        <div className="panel stack w-full max-w-[380px] p-7">
            <div className="row justify-center gap-[13px] text-[20px] font-semibold">
                <Logo />
                Wushang
            </div>
            <h2 className="text-center">{t("Login")}</h2>
            {denied && (
                <p role="alert" className="text-center text-sm">
                    统一登录未完成，请确认账号有管理权限，或使用面板密码。
                </p>
            )}
            {myWeb && (
                <Button asChild variant="outline" className="w-full">
                    <a href="/api/sso/login">使用统一账号登录</a>
                </Button>
            )}
            <Form {...form}>
                <form onSubmit={form.handleSubmit(onSubmit)} className="stack">
                    <FormField
                        control={form.control}
                        name="username"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t("Username")}</FormLabel>
                                <FormControl>
                                    <Input placeholder="admin" autoComplete="username" {...field} />
                                </FormControl>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="password"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t("Password")}</FormLabel>
                                <FormControl>
                                    <Input
                                        type="password"
                                        placeholder="admin"
                                        autoComplete="current-password"
                                        {...field}
                                    />
                                </FormControl>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <Button type="submit" className="w-full">
                        {t("Login")}
                    </Button>
                </form>
                {settingData?.config?.oauth2_providers &&
                    settingData?.config?.oauth2_providers.length > 0 && (
                        <section className="row my-3 w-full">
                            <Separator className="flex-1" />
                            <div className="muted max-w-[100px] text-center">OAuth2</div>
                            <Separator className="flex-1" />
                        </section>
                    )}
            </Form>
            <div className="stack">
                {settingData?.config?.oauth2_providers?.map((p: string) => (
                    <Button key={p} variant="outline" className="w-full" onClick={() => loginWith(p)}>
                        <OAuthProviderIcon provider={p} className="size-4" />
                        {p}
                    </Button>
                ))}
            </div>
        </div>
    )
}

export default Login
