import { Oauth2RequestType, getOauth2RedirectURL, unbindOauth2 } from "@/api/oauth2"
import { getProfile } from "@/api/user"
import { ProfileCard } from "@/components/profile"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { OAuthProviderIcon } from "@/components/ui/icon"
import { useMainStore } from "@/hooks/useMainStore"
import { useServer } from "@/hooks/useServer"
import useSetting from "@/hooks/useSetting"
import { Boxes, Server } from "lucide-react"
import { useEffect } from "react"
import { toast } from "sonner"

export default function ProfilePage() {
    const { profile, setProfile } = useMainStore()
    const { servers, serverGroups } = useServer()
    const { data: settingData } = useSetting()

    useEffect(() => {
        const oauth2 = new URLSearchParams(window.location.search).get("oauth2")
        if (oauth2) {
            getProfile().then((profile) => {
                setProfile(profile)
            })
            window.history.replaceState({}, document.title, window.location.pathname)
        }
    }, [setProfile])

    const bindO2 = async (provider: string) => {
        try {
            const redirectUrl = await getOauth2RedirectURL(provider, Oauth2RequestType.BIND)
            window.location.assign(redirectUrl.redirect!)
        } catch (error: any) {
            toast.error(error.message)
        }
    }

    const unbindO2 = async (provider: string) => {
        try {
            await unbindOauth2(provider)
            const profile = await getProfile()
            setProfile(profile)
        } catch (error: any) {
            toast.error(error.message)
        }
    }

    return (
        profile && (
            <div className="grid gap-5 lg:grid-cols-[300px_1fr]">
                <div className="panel item stack items-center self-start text-center">
                    <Avatar className="h-[160px] w-[160px] border border-[var(--line)]">
                        <AvatarImage
                            src={
                                "https://api.dicebear.com/7.x/notionists/svg?seed=" +
                                profile.username
                            }
                            alt={profile.username}
                        />
                        <AvatarFallback>{profile.username}</AvatarFallback>
                    </Avatar>
                    <div>
                        <h2>{profile.username}</h2>
                        <p className="mute">IP: {profile.login_ip || "Unknown"}</p>
                    </div>
                    <ProfileCard className="w-full" />
                </div>
                <div className="stack">
                    <div className="cards">
                        <div className="panel item">
                            <p className="muted row">
                                <Server className="h-4 w-4" /> Servers
                            </p>
                            <strong className="text-[28px] font-semibold">{servers?.length || 0}</strong>
                        </div>
                        <div className="panel item">
                            <p className="muted row">
                                <Boxes className="h-4 w-4" /> Server Groups
                            </p>
                            <strong className="text-[28px] font-semibold">
                                {serverGroups?.length || 0}
                            </strong>
                        </div>
                    </div>

                    <Card>
                        <CardHeader>
                            <CardTitle className="row">
                                <Boxes /> Oauth2 bindings
                            </CardTitle>
                        </CardHeader>
                        <CardContent className="stack">
                            {settingData?.config?.oauth2_providers?.map((provider) => (
                                <div key={provider} className="row between wrap">
                                    <section className="row">
                                        <OAuthProviderIcon
                                            provider={provider}
                                            className="size-4 text-[var(--mute)]"
                                        />
                                        <p>{provider}: </p>
                                        {profile.oauth2_bind?.[provider.toLowerCase()] && (
                                            <span className="badge">
                                                {profile.oauth2_bind?.[provider.toLowerCase()]}
                                            </span>
                                        )}
                                    </section>
                                    {profile.oauth2_bind?.[provider.toLowerCase()] ? (
                                        <Button
                                            variant="destructive"
                                            size="sm"
                                            onClick={() => unbindO2(provider)}
                                        >
                                            Unbind
                                        </Button>
                                    ) : (
                                        <Button size="sm" onClick={() => bindO2(provider)}>
                                            Bind
                                        </Button>
                                    )}
                                </div>
                            ))}
                        </CardContent>
                    </Card>
                </div>
            </div>
        )
    )
}
